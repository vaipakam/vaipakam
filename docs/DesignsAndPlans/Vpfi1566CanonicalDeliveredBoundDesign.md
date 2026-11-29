# #1566 — bounding reward payouts by funding delivered for rewards

**Status:** RATIFIED — the owner chose **Option F plus the dedicated
delivered-custody holder** (2026-08-31; §5b records the decision). The
question this note existed to enable — which quantity bounds a payout on the
CANONICAL chain — is answered: the delivered bound (`received − paid`) over
dedicated custody, with user value never commingled. What remains is closure
work, not a choice: the implementation-ready slices below (custody holder,
migration, era ceremonies, transport machinery) and their cards. An earlier
status line still called this an open decision with no code change proposed,
which let a reader treat the ratified sections as unresolved.

**Card:** #1566 (fund-safety; successor to the auto-closed #1498).
**Related:** #1434 P1-b (`83483149e`), #1555 (`e655030026`), #1499, #1460.

---

## 1. What the card says, and what has changed under it

#1566 was filed **2026-08-04**. It describes one defect spanning both chain
roles, and names its remaining dependency as *"#1434 P1-b — the paid side"*.

**P1-b merged on 2026-08-20**, sixteen days later. The card has not been re-read
against the tree since. Doing that first changes the shape of the work substantially — but **not simply
in the direction of less**. Two pieces of the card are already built; two failure
modes it never modelled are added in §2. The scope is DIFFERENT, not smaller:

| Card's claim (2026-08-04) | Tree today |
| --- | --- |
| the delivered bound is unbuilt; design it with P1-b | **built for mirrors, ARMED DAYS ONLY.** `deliveredFreshBound` returns `received − paid`; both counters are armed-scoped, and a pre-`D*` slice is paid before the walk that reads them |
| three drifted copies of the headroom arithmetic (#1499) | **collapsed by #1555.** All enforcement sites call `LibVpfiRecycle.backingPosition` |
| the fix must cover every claim path | **partly, and NOT "all enforcement sites"** — #1555 collapsed the PAYOUT and SWEEP gates onto `backingPosition`; `_entryExecutableNow` never used it and still measures `balanceOf` directly on canonical. Searching that helper's callers finds three of four |

So the remaining defect is **differently shaped and more precisely locatable**
than the card describes — two pieces already built, two failure modes it never
modelled. Not narrower. It is worth stating exactly.

## 2. The defect, scoped by chain role

`deliveredFreshBound` opens with:

> `if (!LibVaipakam.isMirrorRewardChain(s)) return type(uint256).max;`

**On a mirror**, an ARMED-day payout is bounded by what was actually delivered
to that chain for rewards. That is the property #1566 asks for, and it is live —
**for armed days only.**

**The legacy slice on a mirror is NOT covered, and it DEFEATS the armed bound
rather than merely sitting outside it.** Both counters
(`rewardBudgetArmedFreshReceived` / `...Paid`) track armed fresh by definition,
and a pre-`D*` entitlement is paid O(1) by `_processEntry` *before* the walk that
consults `deliveredFreshBound` ever runs. Critically, **that spend never
increments the paid counter** — `_processEntry` does not touch it — so the walk
still sees the entire `received − paid` allowance afterwards.

A claimant holding both a legacy slice and an armed tail therefore spends twice
against one balance: 100 VPFI delivered beside 100 VPFI of borrower custody lets
one claim pay 100 legacy plus 100 armed, clear the aggregate `backingPosition`
check against the 200-token balance, and drain the custody — while the armed
bound reports itself satisfied. So the mirror bound is not "correct but partial";
it is **evadable** by any claimant with entitlements on both sides of `D*`.

**There is a THIRD chain role, and it is the least bounded of the three.**
`isMirrorRewardChain` is `!isCanonicalRewardChain && baseChainId != 0`, so
detaching a former mirror with `setBaseChainId(0)` leaves a deployment that is
neither canonical nor a mirror. In that state `deliveredFreshBound` returns
`type(uint256).max` while the three chain-role-guarded paid writers stop
recording (the administrative two do not: the role change itself can retire the
residual by assigning `paid = received`, and the unguarded seeder stays callable)
— while
persisted armed-day stamps stay claimable. An armed claim there is bounded by
nothing but the balance, and nothing even tracks what it spent. Any fix must
decide what this role does rather than inheriting the mirror check's negation,
which is how it arose.

**On canonical Base, there is no bound at all** from that function either, so the
claim gate falls through to `backingPosition`'s un-earmarked figure —
`balanceOf − recycleBucket − strandedRecoveryReserved − recovered-position`.
That figure still contains every other owner of the Diamond's VPFI, and **four
of them are user-owned**: a live swap-to-repay intent's `custodialCollateral`,
liquidation `fallbackSnapshot` custody, and — on a Diamond upgraded from
pre-#1352 — `borrowerLifRebate`'s held and settled-but-unclaimed forms (§4). A reward
payout drawing on those spends a borrower's collateral.

**So the axis split is not clean, and an earlier revision of this note said it
was.** What is closed is *armed-day payouts on mirrors, in isolation*. What is open is
*canonical payouts*, *pre-`D*` payouts on mirrors*, *the combination of the two
on one claimant* (which evades the armed bound outright), and *the detached
"neither" role*, which is bounded by nothing at all. The mirror path looks solved
from the armed side, which is precisely why three of those four went unnoticed.

## 3. Why "subtract one more owner" is not the answer

Recorded on the card and worth restating, because it is the option that will
look cheapest to anyone picking this up:

- the list of owners **grew in every review round it was declared complete**;
- a missing entry in a subtraction produces **no visible failure** — which is
  precisely how each one went unnoticed;
- two owners are invisible to the obvious patch: funding a VPFI payroll stream
  or a buyback moves the earmark *out of* `treasuryBalances`, so subtracting
  treasury does not see them;
- and it has been tried. Subtracting `treasuryBalances[vpfi]` during #1555 was
  **reverted in the next round**: it diverged the claim gate from the RL-3
  expiry predicates, so expiry clocks kept running while claims reverted and an
  entitlement could lapse without its holder ever having a usable window. A fix
  that manufactures a fresh way to lose user value is the signal to change
  approach, not to add a sixth subtraction.

`backingPosition`'s own natspec marks its list **NOT AN AUDIT** — what
adversarial review happened to notice, not a systematic sweep.

## 4. The question this note exists to put

On a mirror, "delivered for rewards" has an unambiguous referent: a remittance
arrived, carrying an amount. **On the chain that ORIGINATES rewards, nothing is
delivered** — the budget is scheduled and minted. So the canonical bound has to
be defined, not merely ported, and the options differ in what they promise a
claimant:

**Option A — the day's own stamped pool. NOT a fund-safety closure, and an
earlier revision of this note recommended it as one.** `scheduleFloor` is
computed from the emission schedule and remaining 69M accounting capacity;
stamping it neither mints, transfers, nor earmarks anything in the Diamond. A
payout below one day's stamped half can therefore still be funded from borrower
collateral, and successive days repeat the draw. It bounds *how much a day may
price*, which is a different question from *what is actually set aside*.
It may still be worth having as a sanity ceiling. It does not establish the
delivered-or-set-aside invariant and must not be treated as sufficient.

**Option B — a canonical emissions earmark.** Give Base the mirror's shape: a
`received`-analogue **incremented only when VPFI actually becomes available to
the reward programme, never when emission is merely "allocated"**, and canonical
WRITERS for the paid side.

The funding half is the part that is easy to get wrong, and getting it wrong
reproduces Option A's defect exactly: a canonical claim **transfers existing
VPFI** out of the Diamond (`_deliverReward` → `safeTransfer`), while minting is a
separate admin operation (`TreasuryFacet.mintVPFI`). So a counter incremented at
allocation time is accounting with no funding behind it, and the allowance it
authorises can still be paid out of borrower custody. The credit must be tied to
tokens the programme actually holds. **The canonical writers must see every OUTFLOW, not merely every payout** — an
outbound remittance and a compensation dispatch both move earmarked tokens off
Base with no claimant involved, so charging only the payout and settlement
writers leaves the earmark reusable once its tokens have already left. Legacy
payouts are one of the outflows they must see, and — adding
canonical versions of the existing writers is not enough, because pre-`D*`
payouts run through `_processEntry` before the armed walk and none of those
writers sees them, so a canonical claimant holding both spends the earmark twice:
the evasion §2 documents on mirrors, ported along with the shape. The existing
paid counter also cannot simply be reused: its writers are **five, not three** —
the claim walk, the expiry sweep, the forfeit sweep, a role-change residual
retirement assigning `paid = received`, and an ADMIN-gated `seedArmedFreshPaid`
that increments with **no** `isMirrorRewardChain` guard at all. The first three
are guarded by `isMirrorRewardChain`, and its storage docs define
it as mirror-era delivered spending. Add a Base `received` analogue without
changing them and canonical payouts never decrement the allowance, so every later
payout reuses the whole earmark. `rewardEmissionsBudget` already exists but is a
**buyback routing target** fed by `LibTreasuryBuyback._routePriority`, not an
earmark the claim path consults — so this is either a new counter or a
deliberate re-purposing of that one.
*Cost:* a new invariant to maintain, and a migration question for a deployment
that has already paid rewards under the old rule.

**Option C — hold the canonical side on the balance figure deliberately**, and
close the fund-safety gap by earmarking the USER-OWNED classes instead of all
owners. There are **four, not two**: a live swap-to-repay intent's
`custodialCollateral`; liquidation `fallbackSnapshot` custody;
`borrowerLifRebate[loanId].vpfiHeld`, which stays non-zero for loans
grandfathered from a pre-#1352 deployment; **and
`borrowerLifRebate[loanId].rebateAmount`**, which is the SETTLED-but-unclaimed
form of the same money — `settleBorrowerLifProper` zeroes `vpfiHeld` and stores
the borrower's retained share there, where it sits in Diamond custody until
`claimAsBorrower` transfers it. Reserving only the held form leaves the settled
form spendable, so a reward payout consumes it and the borrower's later claim
reverts.

That fourth class is worth dwelling on: it is the same storage examined under
#1867 (the prepay-sale stranding) hours before this note was written, and the
connection to this card's custody list was not made. Two cards reading one slot
for different reasons, neither seeing the other's. An earlier revision of this note named
only the first two — reserving those alone would still let rewards consume a
borrower's VPFI and leave the later settlement reverting or underpaying.
It is a bounded list, which is the argument for it; but "bounded" only helps if
the boundary is drawn correctly, and mine was not on the first attempt.
*Cost:* it accepts that an operational over-draw remains possible — and on a
Diamond-as-treasury deployment that is not merely a budget question: a funded
VPFI payroll stream debits `treasuryBalances[vpfi]` while the tokens stay in the
Diamond, so an unreserved reward payout can consume a liability owed to a real
payee. That belongs in the disclosure, not under "operational". It is also a
subtraction, which §3 argues against on the general case; **and on an upgraded
Diamond it cannot find what it is meant to protect.** `fallbackSnapshot` and
`borrowerLifRebate` are loan-keyed mappings with no enumerable aggregate, so a
new counter cannot discover existing `vpfiHeld`, `rebateAmount` or fallback
custody on-chain. Writers started at upgrade time reserve **zero** for precisely
the grandfathered balances this option exists to protect. Any costing must
include an aggregation mechanism — an off-chain enumeration whose PRODUCERS AND
CONSUMERS ARE BOTH FROZEN across it — reward claims paused as well as intent
creation and fallback snapshotting, because a pre-`D*` claim executing after the
snapshot but before the reserve is live transfers the very tokens being counted — pausing intent creation and fallback snapshotting from before
the enumeration's block until the writers are live. Atomicity with the upgrade is
not sufficient on its own: the enumeration necessarily observes an earlier block,
so a loan can open an intent or take a snapshot between that block and the
writers going in, and that custody is absent from both the seed and every later
delta. Only freezing the producers closes the window — or a lazy per-loan reservation on first touch. **The
lazy variant does not work on its own**: an untouched grandfathered loan stays
absent from the aggregate until something touches it, so an intervening reward
claim consumes exactly the tokens it was meant to reserve. Seeding has to precede
enabling, whichever mechanism carries it.

**Option D — segregate the funding physically.** All three options above leave
reward funding in the shared Diamond balance and differ only in how they *reason*
about it — a bound, a counter, or a subtraction list. The alternative is to stop
sharing: hold canonical reward funding in a dedicated set-aside, and let claims
spend only from there. Ownership ambiguity is then structural rather than
accounted, so no list can be incomplete and no counter can drift from reality —
the failure mode that produced this card twice.

*Cost:* it is the largest change of the four, and it has to answer for the paths
that currently rely on one pooled balance — mirror remittance arrival, expiry and
forfeit routing, and the recycle bucket's own credits. It also needs a migration
for funds already held. **It is nonetheless the only option that removes the
question rather than answering it**, and it was absent from the first two
revisions of this note because I was looking for a better bound rather than for a
different arrangement.

**Option F — do not commingle in the first place: leave user value in the
user's vault under a LIEN.** (Owner proposal, 2026-08-31.)

All of A–E accept that user-owned VPFI sits in the Diamond's pooled balance and
argue about how to reason about it. F removes the premise: the four user-owned
classes stay in their owner's vault, encumbered, and the protocol pulls at the
moment it is entitled to — never in advance. A reward payout transfers from
`address(this)`, so value that is not there cannot be reached. No list, no
counter, no subtraction.

**This is not a new mechanism; it is the repository's dominant one.**
`LibEncumbrance` already provides `createCollateralLien`,
`encumberLenderProceeds`, `encumberBorrowerProceeds`, `encumberActiveHeld`,
`migrateActiveHeld` and `lienIntentCapital`, consumed by `ClaimFacet`,
`DefaultedFacet`, `AddCollateralFacet`, `EarlyWithdrawalDirectFacet` and
`BackstopFacet`. Lender and borrower PROCEEDS are already held this way. The
withdrawal chokepoint is live: `vaultWithdrawERC20` bounds every exit by
`LibEncumbrance.freeBalance`, and `VPFIDiscountFacet.withdrawVPFIFromVault`
reverts `VPFIEncumberedByActiveLoan` above it.

So the four classes #1566 is about are the EXCEPTIONS to the house pattern, not
the rule — and CLAUDE.md states the architecture they depart from outright:
"Each user's assets are held in their own isolated vault — **no commingling**."
Read that way, #1566 is not a bound that needs choosing. It is a commingling
defect in four places, and F is the repair.

*What F does not cover, and must not be assumed to:*

1. **Treasury / payroll.** `treasuryBalances[vpfi]` is a protocol liability, not
   a user vault, and stays in the shared balance. On a Diamond-as-treasury
   deployment an unreserved payout can still consume money owed to a real
   payee. F must be paired with an answer for that class — its own set-aside, or
   its own earmark.
2. **Grandfathered balances.** Existing `vpfiHeld`, `rebateAmount` and fallback
   custody are ALREADY in the Diamond, and they are loan-keyed with no
   enumerable aggregate — the same problem C has. F is more tractable here
   (each loan's value can be returned to its vault at that loan's next touch,
   so the exposed remainder shrinks monotonically instead of needing a frozen
   census) but the remainder still needs a bound while it drains.
3. **The chokepoint becomes fund-safety-critical.** Today `freeBalance` protects
   a user from over-withdrawing. Under F it also protects rewards from
   consuming user money, so every bypass of `vaultWithdrawERC20` becomes a
   fund-safety hole rather than an accounting one, and deserves that scrutiny.
4. Each mover must be reworked to pull-at-use: intent fill, fallback seizure and
   LIF settlement currently take custody up front. Seizure remains possible —
   the Diamond controls the vault — so the lien is enforceable.

*Relation to D:* F is D's guarantee reached from the other side. D segregates the
REWARD funding; F declines to commingle the USER funding. Both make the
ownership question structural rather than accounted, but F reuses machinery that
already exists and is already tested, and it does not have to re-home remittance
arrival, expiry routing, forfeit routing or the recycle bucket's credits — which
is the bulk of D's cost.

> ⚠️ **That cost advantage did NOT survive review, and the comparison above is
> retained as the state of knowledge AT the decision, not as the ratified
> costing.** The review-hardened specification adds the dedicated
> delivered-custody holder — which re-homes every fresh outflow and absorption
> to that holder, changes the funding gates, and adds protected recycled
> custody — i.e. the bulk of the very re-homing this paragraph credits F with
> avoiding. The honest scope of the ratified design is **F plus the delivered
> holder**, and its justification is structural (user value is never
> commingled, and delivered reward funding is custody no foreign transfer can
> reach), not avoided work. F still avoids re-homing the USER-side flows D
> would have moved; the REWARD-side re-homing arrived anyway.

**The decision is between B, C, D, E and F.** Option A is retained above as an
analysed-and-rejected step, not as a candidate: it does not satisfy the
fund-safety invariant, so presenting it as one of the choices would offer an
owner something that cannot close the card.

**Option E — mint on use.** Anticipated by `TreasuryFacet.mintVPFI`'s own
natspec and materially different from all of the above: for canonical FRESH
emissions, mint at the moment a user pulls, and mint to the Diamond only when
remitting to a mirror or converting expired/forfeited fresh value. Fresh reward
value then never sits in the shared balance at all, so it cannot be drawn from
borrower custody and cannot be double-spent by a legacy path — the emission
schedule bounds it, which is a bound that already exists.

*Cost:* it changes the supply story (tokens exist only once claimed); it does not
by itself cover the RECYCLED half, which really is held value; mirrors still need
the delivered bound they already have; and it needs the same expiry-predicate
reconciliation as everything else.

**Two things it CANNOT be built out of, both worth stating before anyone starts.**
It cannot use `TreasuryFacet.mintVPFI` from a claim: both claim entry points
already hold the shared `nonReentrant` guard and that function re-enters it, so
every pull would revert. Option E requires a claim-callable mint primitive —
guard-compatible and authorised for the claim path specifically — not a reuse of
the admin one. And the emission schedule is not the only ceiling: the token
carries a global supply cap, and other ADMIN-authorised allocation mints can
consume its remaining headroom before a delayed reward is claimed, so a payout
the 69M schedule authorises can still revert at the cap. Headroom has to be
reserved for unclaimed entitlements, or the option converts a custody problem
into a mint-failure one.

**This note does not pick between them.** **B** establishes
"bounded by what was set aside" inside the shared balance, at the cost of a new
invariant, five writers to reconcile and a migration. **C** narrows the goal to
the user-owned classes and accepts an operational — and, on a Diamond-as-treasury
deployment, a payroll — exposure, at the cost of an aggregation it cannot perform
without a frozen migration. **D** removes the ownership question entirely by
holding reward funding outside the shared balance, at the cost of being the
largest change and having to re-home remittance, expiry and forfeit routing. **E** takes fresh emissions out of the shared balance entirely by minting
only on use, at the cost of changing the supply story and leaving the recycled
half still to solve. **F** declines the premise the other four share — it leaves
user value in the user's own vault under a lien, so there is nothing commingled
to reason about and no subtraction to complete, at the cost of reworking each
mover to pull-at-use, of making the withdrawal chokepoint fund-safety-critical
rather than merely user-protective, and of not covering treasury/payroll or the
grandfathered balances already inside the Diamond. That is an owner call, and it
is a five-way one.

**F is the one the owner chose (2026-08-31).** This section records the
trade-off; the decision and everything that follows from it are in §5b — the
per-class assessment that came out of scouting F against the tree, and the
explicit statement that F settles only the **USER-OWNED HALF** of the first of
#1566's three required closures, not the closure.

The rest of closure 1 is **not** a list of earmarks for the non-user owners.
§5b establishes why that framing fails — the list of owners is provably
incomplete and known to be — and replaces it with the delivered bound, which
makes closure 1 and closure 2 one mechanism. An earlier revision of this
paragraph named payroll and the buyback budget here as though naming them were
the remedy.

## 5. What is true regardless of the option

- **There is NOT exactly one definition to change, and an earlier revision of
  this note said there was.** `backingPosition` is an enforcement gate in
  `RewardClaimFacet`, `RewardHorizonSweepFacet` and `InteractionRewardsFacet`,
  and a read in `InteractionRewardsLensFacet`. But
  `LibInteractionRewards._entryExecutableNow` **does not call it at all**: its
  delivered-bound branch is mirror-only, and on canonical it measures
  `balanceOf(...) >= _userClaimFundingNeedView(...)` directly. A new canonical
  earmark that makes claims reject through `backingPosition` while that
  predicate is untouched keeps executable time accruing against a window claims
  can no longer use — **the exact divergence that got the #1555 attempt
  reverted**, reproduced by a fix aimed at avoiding it.
- **The expiry predicates are separate enforcement sites and must be changed
  explicitly**, not assumed to follow.
- **Arming stays blocked until this closes.** The `BACKING --> ARM` edge is
  live: arming while a reward payout can draw on borrower collateral converts a
  quiet exposure into a routine one, because armed days are when recycled
  claims begin.
- **New custody classes should wait for this**, not be added to a subtraction
  that cannot be completed.

## 5b. DECISION — Option F is ratified (owner, 2026-08-31)

**The owner chose F: keep user value in the user's vault under a lien, and
do not commingle in the first place.** §6 below withheld a recommendation;
it is retained as the reasoning that led here, not as an open question.

### What F settles, and what it does NOT

F answers **the user-owned half of closure 1**, and an earlier revision of this
line said it answered closure 1 outright. It does not, and the counter-example
is already in this note: §2 records that on a Diamond-as-treasury deployment a
funded VPFI payroll stream debits `treasuryBalances[vpfi]` while the tokens stay
in the shared balance, and `backingPosition` does not reserve them.

Payroll value is not user-owned, so no lien on a user vault reaches it. Move or
earmark all four user-owned classes and an unbounded canonical reward claim can
**still** consume tokens already owed to a payee.

**And payroll is not the only one — but STOP HERE, because enumerating them is
the wrong move and the code says so.**

Two earlier revisions of this passage tried to close closure 1 by naming the
non-user owners: first payroll, then `creditBuybackBudget`'s
`baseBuybackBudget` (`TreasuryFacet.sol:652-664`). Review then produced
`commitBuyback`'s `baseBuybackReserved` — the same value one state transition
later (`LibTreasuryBuyback.sol:274-276`) — and `_routePriority`'s
`rewardEmissionsBudget` and `keeperRewardBudget` (`:615-632`). Four rounds, four
extensions of one list, each presented as the one that completes it.

**`LibVpfiRecycle.backingPosition`'s own NatSpec already carries this list, it
already runs to TEN items, and it already says not to trust it:**

> The invariant's three classes are NOT the whole list, and that is the real
> lesson here. Owners of this one balance keep being found: the list has grown
> in every round it was treated as complete. […] **THIS TABLE IS NOT AN AUDIT
> AND MUST NOT BE READ AS ONE.** It lists what ADVERSARIAL REVIEW HAPPENED TO
> FIND.

`baseBuybackReserved` is not among those ten — the eleventh owner, found by the
same method, in the same round as the document predicting it.

#### So closure 1 inverts: bound by what was DELIVERED, not by what is OWED

A subtractive definition — the balance, minus every other owner — can never be
proven complete, because completeness is a claim about code nobody has written
yet. Every future facet that parks value in the shared balance silently widens
the hole, and the only signal is another review round.

The positive form is complete by construction: **a reward payout may draw only
on VPFI delivered FOR REWARDS**, tracked by the `received` ledger closure 2
already defines. Everything else in the balance is off-limits by default —
payroll, buyback budget, buyback reserved, keeper budget, emissions budget, and
the twelfth owner nobody has written yet — without any of them being named,
because the bound never asks who owns the rest.

This is closure 2's chokepoint inversion applied to the other side, and it means
**closures 1 and 2 are one mechanism rather than two**. Closure 1's remaining
work is F for the user-owned classes (so user value is not in the shared balance
at all) plus the delivered bound (so nothing else in it is reachable). It is not
F plus a list.

**The enumeration above is retained as MOTIVATION, not as specification.** Do
not build an earmark per named owner; if the delivered bound is built, none of
them needs one.

It does not touch the other two closures either, and choosing it does not shrink
them:

- **Closure 2 — the legacy settlement paths** remain open. A pre-`D*` payout
  spends without recording, and the pre-cutover branches of the expiry sweep
  and the forfeit chunk move legacy value into the recycle bucket without
  charging the delivered ledger either. That is a keeper-drainable path with
  no claimant involved.
- **Closure 3 — the detached "neither" role** remains bounded and recorded by
  nothing.

**Arming stays blocked until all three close**, per §5. Reporting F as "#1566
done" would be the status-claim failure this programme has already recorded
twice.

### Per-class applicability — F is not uniform across the four

Scouted against the tree 2026-08-31 — and at that first scout, three
classes took the lien cleanly and one appeared to need its own decision.
**That is no longer the state: all FOUR classes now have selected,
non-uniform treatments and NO class is decision-blocked** — the intent
class resolved via the fill-time hook (marked FITS in the table below),
and the later analysis concludes F applies to all four with no further
owner ratification required. This paragraph's original wording survived
that resolution and read slice 3 as blocked on a decision already made.

| Class | Verdict | Why |
| --- | --- | --- |
| `vpfiHeld` (grandfathered) | **Draining, but NOT self-bounding** | #1352 retired the peg-custody borrower path, so no new ones are created and next-touch migration drains it monotonically. That is not the same as safe — see below |
| `rebateAmount` (settled, unclaimed) | **Draining, but NOT self-bounding** | Same shape, same drain, and the worse tail: a settled rebate nobody claims may never receive another touch at all |
| `fallbackSnapshot` custody | **Needs every consumer, not one** | The lien is enforceable without moving tokens, but `ClaimFacet` is not the only consumer — see below |
| Intent `custodialCollateral` | **FITS — via the fill-time hook** | Resolved after this table was first written. `preInteractionImpl` is an authenticated protocol call at fill; the lien decrement, pull and VPFI restamp happen there. See below |

#### The drain does not bound the remainder, and cannot prove it reached zero

An earlier revision of the two rows above said "the exposed remainder shrinks
monotonically with no census needed", and treated that as closing the class.
**It does not, and the difference matters because arming is gated on it.**

Next-touch migration is a rule about loans that ARE touched. On an in-place
upgrade every grandfathered loan that has not yet been touched still leaves its
`vpfiHeld` or `rebateAmount` sitting in the Diamond, where a reward payout can
consume it — for however long it stays untouched, which for a settled-unclaimed
rebate can be forever. Monotone decrease says the exposure never grows. It says
nothing about how large it is now.

**The remainder IS provable on-chain, and an earlier revision of this subsection
said the opposite.** It argued from `LibVaipakam.sol:3547` — `mapping(uint256 =>
BorrowerLifRebate) borrowerLifRebate`, loan-keyed with no enumerable aggregate —
that there is "no set to walk", and then offered three migration options built on
that premise, two of which required an off-chain census.

The mapping has no aggregate; the **key domain** does. Loan ids are allocated
`++s.nextLoanId`, and `LoanFacet.sol:1386-1393` states that the valid range is
`[1, nextLoanId]` inclusive and that loans are never deleted from `s.loans`.
Reward entries have `nextRewardEntryId` over a sequential mapping
(`LibVaipakam.sol:3486-3491`). An exhaustive walk therefore exists — it just is
not a walk of the mapping.

**Chosen: a paused, paginated sequential-ID scan.** Snapshot each high-water
mark under the pause, scan `[1, snapshot]` across as many transactions as it
takes, migrate the rows that match, and **prove completion when the cursor passes
the snapshot** — including proving an empty range empty, which was the case the
old text called impossible.

It is preferred over a census for a reason beyond convenience: it is
**independently verifiable**. Anyone can re-run the scan against the same
snapshot and check the result. A frozen off-chain census has to be trusted, and
on a migration that decides which balances are claimable, that is the wrong
property to depend on.

The three-option discussion this replaced is gone rather than struck through,
because two of the three were built on the false premise and the third was the
census. Slice 1 carries the chosen mechanism.

**The completion condition is the scan's cursor passing its snapshot**, per
slice 1. An earlier revision ended this subsection with "until one is picked,
slice 1 is not closure 1" — which was correct while three options were open and
became a contradiction the moment the scan was chosen: one reader would treat a
completed scan as sufficient while another kept arming blocked awaiting a choice
that had already been made.

So: **slice 1 is closure 1's user-owned half exactly when the paused scan
completes** over every affected id domain, proven by the cursor. What still
blocks arming beyond that is slice 4's non-user half, which is a different
requirement and is stated there.

#### The fallback class needs every consumer, not just the claim path

`ClaimFacet` clears the snapshot on first claim, which is what made it look like
the single pull point. It is not. A `FallbackPending` loan can be consumed by
several other paths before any claim happens:

- `RiskMatchLiquidationFacet.attemptInternalMatchAutoDispatch` → `_settleLeg`
  pays the lender and the matcher directly out of Diamond custody on its
  `fromDiamondCustody` branch (`RiskMatchLiquidationFacet.sol:538-559`).
- A successful cure in `AddCollateralFacet` transfers the snapshot from the
  Diamond back to the borrower's vault.

`fallbackSnapshot` is referenced by six facets, not one. If F leaves the
collateral in the vault while only the claim path learns to pull from it, those
paths either spend unrelated Diamond custody or revert outright while the
liened collateral sits untouched — and the revert is the *lucky* outcome.

**The class is clean only once internal matching, cure, backstop, retry and
claim all read the new custody source.** That is a slice-2 scope statement, not
a caveat.

### The intent class — RESOLVED (this heading previously said "structural")

### The intent class — RESOLVED, and this section previously had it wrong

`commitSwapToRepayIntent` decrements the collateral lien and withdraws the
collateral to `address(this)`, because the Diamond is then the **maker** of an
aggregator limit order whose `makingAmount` is that collateral. The order is
filled by an arbitrary third party through the aggregator, which pulls from the
maker.

**An earlier revision of this section then said "there is no protocol call at
fill time to pull at", called the class structurally unfixable, and put two
expensive reworks to the owner. That premise is false, and the tree contradicts
it directly.**

Every intent order requires `needPreInteractionCall` ON
(`SwapToRepayIntentFacet.sol:105-111`). At fill, the LOP calls
`IntentDispatchFacet.preInteraction`, which dispatches on `orderHashKind` to
`LibSwapToRepayIntentSettlement.preInteractionImpl` — a function that already
does a reverse-index lookup from `orderHash` to `loanId` and **already rejects
any caller that is not the pinned `lopAtCommit`**. The fill sequence is
`preInteraction → balance transfer → postInteraction`.

The dispatcher and hook are exercised today through the **buyback** branch of
that same `orderHashKind` switch — `BuybackEndToEndIntegrationTest.t.sol:151`
and `BuybackIntentLedgerTest.t.sol` call `preInteraction` directly against the
Diamond.

⚠️ **The swap-to-repay branch's fill is NOT tested, and an earlier revision of
this note cited it as though it were.** `SwapToRepayIntentFacetTest.t.sol:15-34`
lists that waterfall under **"Out of scope for this file (lands in a separate
fork test with a real Fusion mock router + EIP-712 signing rig)"**. That is a
description of a test that does not exist, and citing it was precisely the error
this note warns about elsewhere — reading a comment as evidence of behaviour.

The conclusion below still stands, because it rests on source read directly
rather than on that citation: the trait requirement, the authenticated
`preInteractionImpl` body, and the partial-fill setting. But **ratifying it into
code requires the fill test that does not yet exist** — the pull, the transfer,
post-settlement, and a post-pull failure proving the lien decrement and vault
withdrawal revert atomically. That test is a prerequisite of slice 3, not a
follow-up to it.

So there is an authenticated protocol call, at fill time, keyed to the exact
order, immediately before the aggregator pulls. That is precisely the pull point
pull-at-use requires, and it exists today for an unrelated reason (balance-delta
snapshotting).

Two properties make it sufficient rather than merely available:

- **Exactly one fill.** `allowPartialFills` and `allowMultipleFills` are
  required OFF, so the hook fires once and the full `makingAmount` moves. There
  is no partial-pull bookkeeping to design.
- **Atomicity.** If anything after the hook fails, the whole fill reverts and
  the pull reverts with it. The collateral is either in the vault or spent on
  the fill the borrower authorized — never stranded in between.

**So F applies to the intent class after all**: leave the collateral in the
vault under a lien, and have `preInteractionImpl` atomically decrement the lien
and pull the full amount into the Diamond immediately before the LOP takes it.

**The tier restamp moves with the withdrawal.** `commitSwapToRepayIntent` calls
`LibConsolidation.restampUserVpfi(loan.borrower)` immediately after the
withdrawal when the collateral is VPFI, because `vaultWithdrawERC20` only
updates the tracked balance (`SwapToRepayIntentFacet.sol:553-563`). Moving the
withdrawal to fill time without moving that restamp leaves the borrower stamped
at the pre-fill balance after the tokens are sold — inflating their fee tier and
staking credit on VPFI they no longer hold. Lien decrement, pull and restamp are
one atomic step, not a pull with two neighbours.
The window in which value sits commingled shrinks from "the life of the order"
to "within one transaction, between two calls" — which is not commingling in any
sense the closure cares about.

**The two earlier candidates are retained below, because the owner was asked to
ratify a split and should see what it was and why it is withdrawn**, not merely
find it gone:

1. ~~**Maker becomes the VAULT**~~ — reworks the order-construction and
   signature path and adds a per-vault ERC-20 allowance surface that does not
   exist. Unnecessary: the hook gives the same result without touching either.
2. ~~**This one class keeps custody and gets an EARMARK**~~ — was the
   recommendation, on the strength of `intentAggregateAllowance[asset]` already
   aggregating the quantity. It is still the cheapest *fallback* if the hook
   route hits something this scout missed, but it concedes a permanent
   commingled class to avoid work that turns out not to be needed.

**No owner ratification is required for a split any more, because there is no
split** — F applies to all four classes. What remains for the intent class is
ordinary implementation, and it belongs in slice 3.

### Slicing

> Every requirement established in the analysis above appears HERE, because the
> slices are what an implementer follows.

**0. A paused PRE-MIGRATION SOLVENCY RECONCILIATION, before any custody row
moves.** The exposure this design repairs may already have been exercised:
reward claims may have spent part of the very backing the grandfathered
`vpfiHeld`, rebate and VPFI-fallback rows assume, so the Diamond may not hold
enough VPFI to back every enumerated row independently of payroll, treasury and
the other commingled owners.

> **The fallback class leaves this slice (O1 = A, 2026-10-07).** Every chain
> that runs slice 2 is a fresh deploy, so no Diamond-held fallback row exists to
> reconcile, write down or migrate. The fallback-specific requirements below (the
> five-ledger write-down, the two-moment timing rule and its top-up carve-out)
> describe work that will not be built. Two requirements stated in this slice
> are prospective rules rather than migration rules, and S2b builds them: a
> failed retry restores the vault custody it borrowed, ending with one restamp
> after the inverse moves; and the full-repayment terminal does not re-count the
> fallback amount into the lien. The intent class and the grandfathered fee
> classes are outside this docs pass.

**The enumeration covers all FOUR grandfathered classes — including the
VPFI-denominated live intent commits (`custodialCollateral`) that slice 3
leaves in Diamond custody until fill or cancellation.** An earlier revision
listed three and omitted the intent class, whose teardown branch returns old
custody on fill/cancel: the old-custody COUNT gates arming but proves nothing
about whether the tokens still exist, so an intent teardown could revert — or
return unrelated payroll/treasury custody to the borrower — for exactly the
reason the other three classes are reconciled. Every class whose rows the
migration or its retained old-custody branches will move at face value enters
the same reconciliation: dedicated backing proven or zero, replacement
funding or a recorded shortfall disposition, and the old-custody branch for
intents may not execute ahead of that certification any more than the cursor
may.

**And the freeze is a GATE the fill path reads, not a hope — the LOP
hooks are not pause-gated, so slice 0 carries an explicit
RECONCILIATION-MODE flag checked by both intent hooks and the
old-custody fill branch.** Without it, a pre-upgrade order can fill
while the paginated scan is still deciding whether its commingled
collateral is backed — consuming unrelated payroll or treasury custody
and deleting the intent before the scan reaches it, iteration order
deciding who bears the shortfall in exactly the way slice 0 exists to
prevent. The flag is set before the scan's first page and cleared at
certification; a fill attempted under it reverts retryable.

**And a written-down LIVE intent needs its ORDER changed, not just its
ledger — the standing order immutably hashes the original amount.** The LOP
order key is a keccak over its parameters, `makerAmount` included
(`SwapToRepayIntentFacet.sol:577-610`), so a disposition that writes the
row down while leaving the order standing has changed a number the fill
path never reads: the LOP still pulls the FULL original amount from
commingled custody on fill, and shrinking the approval instead merely
bricks the fill into a revert. For the live-intent class the disposition
menu therefore narrows to two executable forms — **full replacement funding
(the order stays as reviewed), or atomic cancel-and-recreate at the
post-disposition amount** (the Diamond is the maker on custodial commits,
so cancellation is its own act, and tombstone-without-recreate is the
degenerate case).

**And "recreate" means a NEW order in every keyed index, under a FRESH
nonce — not the old order with a smaller number.** These are
no-partial/no-multiple-fill orders invalidated by the LOP bit invalidator
keyed on `(maker, nonceOrEpoch)`, and the protocol's own replay registry
(`intentNonceUsed`, `LibVaipakam.sol:4194`) permanently rejects a reused
nonce — so a replacement recreated with the stored `makerTraits` is
terminally unfillable (its slot was consumed by the cancel), and its later
teardown can read the consumed invalidator as ALREADY FILLED and refuse to
return the custody. The recreation therefore allocates a fresh unused
nonce in `makerTraits`, recomputes the order hash, and atomically rewrites
every keyed index (`orderHashToLoanId`, the `orderHashKind` discriminator,
the nonce registry) in the same act as the cancel — **through a
PAUSE-ONLY MIGRATION PRIMITIVE, because the production entries cannot run
under the freeze**: both cancellation paths are `whenNotPaused` and
borrower/deadline-gated, and slice 0 is explicitly paused, so a live
underbacked intent could otherwise take this disposition only by
unpausing into the exact claim/commit race the freeze exists to prevent
(or block the scan forever). The primitive is migration-role-gated,
callable ONLY while the reconciliation freeze holds, and performs the
cancel + fresh nonce + full keyed-record rewrite in one act.

**And the write-down reaches every STORED copy of the amount — for a
`FallbackPending` position that is FIVE ledgers, not two.** The fallback
custody total is split across the three `fallbackSnapshot` collateral
fields; the lender and borrower claim rows carry their own amounts;
`loan.collateralAmount` keeps driving health and liquidation after a
cure; the lien and `protocolTrackedVaultBalance` shadow them. Reduce only
the snapshot and a claim row still draws the disposed amount; reduce only
a claim and the migration still moves the full snapshot; leave the loan
figure and an 80-token cure resumes as a 100-token-collateralized loan.
**A FAILED fallback retry RESTORES the vault custody it borrowed** —
`_attemptRetrySwap` is best-effort and returns false when every adapter
fails, and the backstop's partial-match path can early-return nonterminal
with the residual snapshot still active — so the retry's preparatory
lien-release and Diamond-pull must be reversed on failure: collateral
back to the vault, lien re-incremented, tracked balance and the VPFI
tier exclusion restored, the exact inverse of the pull — **with the
EXCLUSION restored BEFORE the vault credit, or an explicit final restamp
after all inverse mutations** (the migration chokepoint's own ordering
rule: the vault credit rolls the borrower's cached fee tier and staking
checkpoint up from whatever exclusion is stored at that moment, and
credit-then-exclude leaves the borrower tier-credited for VPFI still
owed under the snapshot). Anything less
re-creates commingled unprotected custody and silently invalidates the
completed migration on the first adapter outage.

**And the FULL-REPAYMENT terminal must not re-count the migrated
snapshot: `RepayFacet`'s branch increments the lien by `held`
(`RepayFacet.sol:691-695`), which was correct while the snapshot lived in
Diamond custody and is a DOUBLE COUNT once migration has already included
it in the live lien.** On a claim asset differing from the collateral,
`claimAsBorrower` reads the doubled lien as additional collateral payout —
overpaying or reverting against the tracked vault balance. For migrated or
newly vault-backed rows the branch retains the existing snapshot lien
instead of recreating it, and the all-consumer certification covers the
full-repayment terminal alongside partial match and cure.

The disposition reconciles them across TWO moments — **slice 0 rewrites
the three ledgers whose referent is the Diamond-held snapshot (snapshot
split, claim rows, loan collateral entitlement); the lien and tracked
vault balance change only at slice 2's migration**, when their referent
actually enters the vault — and the class certification asserts the
mutual consistency of all five at each moment, not any single figure.
(An earlier revision said "reconciles ALL of them atomically" in slice 0,
one sentence above the timing rule that forbids exactly that for the two
top-up counters.)

**With one timing rule inside that atomicity: the PRE-EXISTING lien and
tracked-balance figures are for the TOP-UP, and slice 0 must not touch
them.** A non-curing top-up is deposited into the VAULT and liened there
at once — `AddCollateralFacet.sol:168-207` ticks
`protocolTrackedVaultBalance` and the lien for the top-up while the
snapshot explicitly STAYS in Diamond custody — so those two counters
currently represent real, separately funded vault collateral, not the
Diamond-held snapshot the shortfall disposition is writing down. Reducing
them for a SNAPSHOT shortfall makes backed top-up collateral withdrawable
or erases its tracked deposit. So: slice 0 reduces the snapshot split,
the claim rows and the loan entitlement; the lien and tracked balance
GAIN the post-disposition snapshot amount only when slice 2 actually
migrates it into the vault — the moment the counters' referent arrives.

**The same rule for the intent class — the commit
AND the loan — because each teardown consumer reads its own.** The
settlement's borrower claim and its re-lien are both computed as
`loan.collateralAmount − consumed`
(`LibSwapToRepayIntentSettlement.sol:288-295, 351-356`) — so rewriting the
order and commit to 80 while the loan still says 100 leaves the fill
recording a 20-unit claim no tokens ever backed: it stays unclaimable or
consumes unrelated vault custody, the same loss one ledger further in. The
disposition therefore rewrites `loan.collateralAmount` (the collateral
ENTITLEMENT) atomically with the commit and the order, and the
certification below covers the loan-level figure too.

**The INTERNAL commit is rewritten in the same act, because the
teardown paths read the STORED amount, not the order.** The settlement
residual is computed from `intentCommits[loanId].custodialCollateral`
(`LibSwapToRepayIntentSettlement.sol:147`), the aggregate allowance is
debited by that same stored figure (`:167`), and cancellation returns it
outright (`SwapToRepayIntentFacet.sol:924-948`) — so a recreation that
rewrites the order to 80 while the commit still says 100 has fixed the
fillable surface and left every internal exit paying out the written-down
20 from unrelated Diamond custody. The recreation therefore rewrites
`custodialCollateral` to the post-disposition amount and adjusts
`intentAggregateAllowance` by the delta, atomically with the cancel and
the new order. Certification of the class requires **no live order
exceeding its post-disposition amount, every recreated order FILLABLE, and
every commit's STORED amounts equal to the certified post-disposition
figures** — amount-only certification of the external order passes a
replacement whose teardown still spends the old number, which is the loss
this class's inclusion in slice 0 exists to prevent — the
executable-balance gate applied to the one class whose liability lives
partly outside the migration's own ledgers. A scan that advances because each id was VISITED
then either reverts partway and blocks arming (aggregate short), or — worse,
when unrelated custody keeps the raw balance high — **transfers that unrelated
custody into user vaults and silently reassigns the historical loss to another
owner.**

So before the cursor may certify anything: reconcile the enumerated liabilities
against **dedicated backing**, and where they exceed it, require **replacement
funding or an explicit, recorded shortfall disposition** (who bears the
historical loss is an owner decision, not a side effect of iteration order).

**And the disposition CHANGES THE LEDGERS the migration reads — a record of
who bears the loss is not backing.** An earlier revision stopped at
"recorded", and slices 1–2 would then still transfer each row's FULL recorded
amount: the scan reverts partway or draws the acknowledged loss from ambient
custody anyway, which is the exact outcome slice 0 exists to prevent, now with
a signature on it. So the disposition is executable or it is not a
disposition: **replacement funding lands as tokens in a separately tracked
funded position the migration debits**, or **the affected entitlements are
written down / reassigned so each row migrates at its post-disposition
amount** — and the cursor's certification gate is the resulting EXECUTABLE
balance (enumerated post-disposition liabilities ≤ dedicated backing plus the
funded position), never the existence of the record.

**And "dedicated backing" STARTS AT ZERO unless a provenance ledger proves
it — labeling the ambient balance is not proving it.** An earlier revision
left the initial dedicated amount undefined, and on a Diamond holding 100
owed to payroll against 100 of enumerated user liabilities the gate then
passes by calling the ambient 100 "dedicated" — the migration moves payroll
custody into user vaults without ever entering the shortfall branch, which is
the loss reassignment slice 0 exists to prevent. This document's whole thesis
applies to its own remedy: the commingled balance is subtractively
unattributable (ten owners, "NOT AN AUDIT"), so **preexisting backing counts
only where an on-chain provenance trail proves the segregation** (a
separately held position, a delta-checked funding event) — and even a
PROVEN amount **relocates into the dedicated holder atomically with the
`received` credit** (or the bootstrap verifies the holder already holds
exactly that attributed custody): proof of provenance in the SHARED
balance publishes headroom payroll can still spend — the collision the
holder exists to prevent, reproduced by the bootstrap that cites its
proof — while a proven-but-unallocated `H` against an empty holder is
imported headroom nothing can pay. Everything
else is UNBACKED until replacement funding lands in the tracked funded
position or the owner records the shortfall disposition. Fund-forward is the
rule here for the same reason it is the rule for `received`: what cannot be
proven is not there.

Solvency first, then movement — a migration must not be the mechanism that
decides who eats a loss nobody has acknowledged. Four rounds of review found
> requirements sitting in the prose while this list still said the superseded
> thing; twice that was a scripted edit that aborted before writing and was
> only partly re-run. Anything not in this list is not being built.

**1. The two draining grandfathered classes — different treatments, not one.**

- **`rebateAmount` (settled, unclaimed): credit it, never lien it — and credit
  the CURRENT NFT HOLDER, not the stored borrower.**
  `LibVPFIDiscount.sol:1113-1118` records that `claimAsBorrower` never runs on a
  `Settled` loan, so a frozen claimant and an encumbrance are both inert — "one
  silently, one permanently". A lien would strand the value the migration exists
  to hand back.

  **"Credit it outright" is under-specified in exactly the case that loses
  somebody's money.** A borrower position is transferable, and the live claim
  path authorizes against `ownerOf(loan.borrowerTokenId)` and pays that holder.
  The nearby `creditBorrowerLifRebateToVault` helper instead pays the stored
  `loan.borrower`, because it serves a special no-claim terminal — so reaching
  for it during migration, which is the obvious thing to do, hands the rebate to
  a former holder and clears the current one's claim **irreversibly**.

  **The payee is TERMINAL-SPECIFIC, and an earlier revision of this bullet
  over-corrected into a universal rule.** I said "resolve `ownerOf` for every
  `rebateAmount`", which is right for the ordinary claim path and **wrong for a
  prepay-sale row** — and the sale terminal unlocks the position NFT, so it can
  transfer before the migration reaches it.

  `creditBorrowerLifRebateToVault` pays the stored `loan.borrower` deliberately,
  and says why: `settleBorrowerLifProper` prices the rebate from that party's
  tier, so paying anyone else a figure computed from this one's tier is a
  mispricing. The principle it states is the rule to follow —
  **"sale PROCEEDS follow the position, a fee REFUND follows the fee payer"**
  (`LibVPFIDiscount.sol:1102-1118`).

  So the migration **reads each row's terminal and uses that terminal's payee**:
  `ownerOf(loan.borrowerTokenId)` where the ordinary claim path would have paid
  the holder, the stored fee payer for a prepay-sale row. A universal `ownerOf`
  would irreversibly hand a transferee a refund the original payer was priced
  for — which is the same class of harm as paying the stored borrower on an
  ordinary row, arriving from the opposite direction.

  **A SANCTIONED payee has no immediate-delivery branch, and the migration must
  not stall on one.** The claim path rejects a sanctioned recipient, and this
  bullet already establishes that a frozen claimant or encumbrance is inert on a
  `Settled` loan — so reverting or skipping the row stops the exhaustive scan
  completing, which **blocks arming indefinitely on a single flagged wallet**,
  while paying anyway violates the gate and clearing the row destroys the claim.

  Such a row is therefore **PARKED**: custody moves to a dedicated frozen holding
  keyed by loan, the scan records it as migrated-and-parked so the cursor
  advances, and a **delisting release path** that **re-resolves and re-screens the payee at
  release**, rather than paying the address resolved during migration.

  For an ordinary rebate row the entitlement follows the borrower-position NFT,
  and a sanctioned holder cannot transfer while flagged — but the transfer gate
  reopens on an authoritative clean read. So a holder who delists and then
  transfers **before** the parked release executes would have the rebate paid to
  them rather than to the buyer, irreversibly. Re-resolving `ownerOf` atomically
  at release closes that window; the stored fee payer is retained **only** for
  the prepay-sale terminal, per the payee rule above. Locking the NFT until
  release is the alternative and is worse — it penalises the holder for the
  protocol's parking decision.

  ⚠️ **But re-resolution needs the anchor to still EXIST at release, and an
  ordinary claim can destroy it.** Once the migration has moved the value out of
  `rebateAmount`, a loan carrying collateral, surplus or another borrower-side
  claim still lets `claimAsBorrower` proceed — and it **burns the borrower NFT**
  (`ClaimFacet.sol:1549-1552`). `ownerOf` then reverts and the parked rebate is
  permanently unreachable: parked to protect it, stranded by an unrelated claim.

  So the **claim path recognises the parked rebate and releases it in the same
  call** when the payee screens clean — or, failing that, the migration records a
  durable payee anchor that outlives the NFT. The first is better: one payout
  path, and it removes the window rather than making an anchor survive it.

  **The park/deliver decision uses `LibSanctionedLock.mustFreezeParty`, not a
  claim-style `isSanctionedAddress` check.** The ordinary read fails OPEN when
  the oracle is unset or reverting, so during an outage the scan would deliver
  immediately to a payee already recorded in `sanctionsConfirmedFlagged` —
  turning the exhaustive migration into a **compliance bypass for exactly the
  wallets already confirmed**, and an irreversible one, since delivery is
  terminal. ⚠️ **`mustFreezeParty` fails closed on a REVERTING oracle, not an UNSET one** —
  it returns `false` immediately for `sanctionsOracle == address(0)` as "regime
  disabled", without consulting `sanctionsConfirmedFlagged`
  (`LibSanctionedLock.sol:329-335`). An earlier revision of this paragraph
  claimed it covers the outage case generally; it covers only half of it, and the
  unset case is the one where the scan would deliver and clear a confirmed
  party's rebate **irreversibly**.

  So the scan carries an explicit **precondition: a configured authoritative
  oracle — checked PER ROW, in the delivering transaction, not once
  before the first page.** A paginated migration outlives any
  scan-start check: the oracle can die between pages, and
  `mustFreezeParty` returns `false` for an address never previously
  recorded — a later page would treat "unavailable" as "clean" and
  irreversibly deliver and clear that holder's rebate. Each IMMEDIATE
  delivery therefore requires an authoritative `Clean` read in its own
  transaction; a `Flagged` row parks, and an `Unavailable` row parks
  TOO (the parked lifecycle already re-screens at release, so parking
  on outage costs only latency, while delivering on outage is the
  irreversible payment the parking exists to prevent). **And the same
  holds for EVERY LATER PARKED RELEASE, because the scan's
  precondition protects only the scan.** Unset the oracle after migration
  and `mustFreezeParty` returns false for the very payee whose confirmed
  flag parked the value: the release path makes the irreversible payment
  the parking existed to prevent, one step later. A parked release
  therefore requires a configured oracle AND an authoritative clean read
  at release time — absent either, the value STAYS PARKED; parked value
  is never released on a disabled regime. The scan-time precondition is
  cheap because the migration is a one-time
  paused operation, so the operator can simply set the oracle first, whereas an
  ordinary user path cannot demand it; the release-time one is cheap
  because a parked row is already the exceptional case. With the oracle configured, the helper's
  `Flagged` / `Clean` / `Unavailable` branches all behave as this paragraph
  needs, and the flag clears only on an authoritative clean read. Parking is what lets completion stay provable without either
  paying a sanctioned party or abandoning their value — and the scan's completion
  proof is exactly why this cannot be left as an operational follow-up.

  An earlier revision also offered "leave the row claimable and migrate only the
  custody" as equally defensible. **Withdrawn** — that branch names no
  destination for the custody it moves, and every destination breaks something:
  the claim path still expects `rebateAmount` to be backed by Diamond custody, so
  moving it to the holder's vault without a lien lets them withdraw it and claim
  again, while leaving it under the unusable terminal-loan lien (or any other
  source) makes the claim spend unrelated Diamond VPFI or revert.

  Making that branch work would mean specifying the retained claim's custody
  source, its withdrawal protection, and a claim-time release — i.e. rewriting the
  claim consumer for a class the migration exists to empty. Immediate delivery is
  strictly less machinery and leaves nothing behind to be wrong.
- **`vpfiHeld` (live loans): a per-loan ENCUMBRANCE paired with a TIER
  EXCLUSION — two counters, not one.** `tierVpfiBalance` deliberately leaves
  ordinary `s.encumbered` value in-tier (`:119-135`) while
  `settleBorrowerLifProper` prices the rebate from the borrower's current tier
  (`:1001-1011`), so an ordinary lien would raise the borrower's own rebate on
  money they owe. But `frozenVpfiOwedByVault` alone is only a tier exclusion,
  **not a lien**: `LibEncumbrance.freeBalance` subtracts solely `s.encumbered`
  (`:691-702`), and the existing freeze flow calls `encumberLenderProceeds`
  *before* incrementing the frozen counter (`LibCloseoutFreeze.sol:88-102`).
  Use one without the other and the borrower can simply withdraw the returned
  `vpfiHeld` before settlement. Both, with explicit release bookkeeping on each
  terminal.

  **The encumbrance needs its OWN record — `loanCollateralLien[loanId]` cannot
  carry it.** That mapping holds a single `Encumbrance` per loan
  (`LibVaipakam.sol:4684`), already occupied by the ordinary collateral, and it
  encodes one asset and one amount. Reusing it either trips its create guard,
  overwrites the collateral reservation, or simply cannot express `vpfiHeld` when
  the collateral asset is not VPFI — which is the common case, since the peg-
  custody path applied to loans of every collateral type.

  So: a **separate per-loan `vpfiHeld` lien** that contributes to `s.encumbered`
  and carries its own migration, transfer and terminal lifecycle. "A per-loan
  encumbrance" was under-specified in a way that reads as "reuse the existing
  row", which is the reading that breaks.

  **Install the tier exclusion BEFORE the vault credit, or restamp again after
  both.** `vaultCreditFromDiamondERC20` rolls the user's tier up from the
  post-deposit tracked balance and whatever exclusion is stored **at that
  moment**, so a straightforward credit-then-exclude implementation leaves the
  cached tier and staking checkpoint counting VPFI the borrower owes — while
  every stored counter looks correct afterwards, which is what makes it hard to
  notice. Ordering is the cheaper fix; an explicit second restamp is the
  fallback.

  **And the move records `protocolTrackedVaultBalance`, exactly as slice 2's
  fallback move does.** An earlier revision specified this migration's lien and
  tier exclusion and stopped there, while the equivalent fallback slice — written
  later — carries the ledger requirement. Same consequence here: `vaultWithdrawERC20`
  caps availability by the tracked counter and `recordVaultWithdraw` underflows
  when no deposit was recorded (`VaultFactoryFacet.sol:566-624`,
  `LibVaipakam.sol:10150-10162`), so the rewritten proper-close or forfeiture
  consumer fails on a row whose tokens, lien and exclusion are all correct. Use
  the Diamond-funded vault-credit chokepoint, or record the exact deposit in the
  same transaction as the custody move.
- **Settling in place is NOT the migration.** An earlier revision called it
  "simpler and probably right". On an arbitrary next touch it prices a rebate at
  the current tier before the terminal outcome exists, while a later default
  should have routed the whole held amount through `forfeitBorrowerLif`
  (`:986-1035`, `:1159-1181`) — paying a premature rebate that survives the
  default. In-place settlement is correct only ON a proper-close terminal, where
  it already happens. It is not a drain mechanism.
- **Position TRANSFER moves the custody too, not only the terminals.** A live
  borrower position stays transferable after migration, and
  `LibConsolidation.consolidateToHolder` re-keys the side-specific lien and moves
  the loan's ordinary borrower collateral (`:124-147`) — it knows nothing about
  an additional per-loan `vpfiHeld` custody or its tier-exclusion counter. So an
  NFT transfer would update `loan.borrower` while leaving that VPFI in the FORMER
  holder's vault, and the eventual terminal then pulls from the wrong vault or
  strands the lien.

  Borrower-side consolidation therefore moves **all three** — the per-loan
  custody, its dedicated lien, and the tier exclusion — **with both vaults
  restamped**. An earlier revision named only custody and exclusion: leaving the
  lien behind would hand the destination vault **withdrawable** `vpfiHeld` while
  the former holder keeps a phantom `s.encumbered` amount, so the new holder
  drains the value before settlement and the terminal release then targets the
  wrong aggregate. Moving the money without its lien is worse than moving
  neither — the sending vault loses
  the exclusion and the receiving vault gains it, or the tier defect this slice
  exists to prevent simply relocates to whichever holder is not being tracked.

  **And `FallbackPending` is a hole in that lazy re-key — the terminal must
  consolidate AFTER the cure, not before it.** Consolidation is skip-not-block
  and `LibConsolidation._isExcludedLive` unconditionally excludes
  `FallbackPending` on both sides (`LibConsolidation.sol:193-205`), while
  `repayLoan` runs `consolidateToHolder` BEFORE accepting and curing that
  status (`RepayFacet.sol:221-234`). So an NFT transferred while the loan sits
  `FallbackPending` never re-keys: `loan.borrower`, the migrated `vpfiHeld`
  custody, its lien, and the exclusion all stay with the FORMER holder, and a
  proper close out of the cure then frees the rebate in the stale vault and
  consumes the claim entitlement — the current holder loses the rebate. Any
  terminal reachable from `FallbackPending` therefore **re-runs borrower-side
  consolidation after the cure returns the loan to a consolidatable state and
  before it settles** (cure → consolidate → settle), so the three-part re-key
  lands on the current `ownerOf` and the release targets the right vault.
  (The forfeit terminals need no payee: `forfeitBorrowerLif` routes the whole
  held amount to treasury.)

  **And a consolidation that returns `Skipped` for a FLAGGED current holder
  parks the entitlement — it must not fall through to the in-vault
  release.** `consolidateToHolder` skips (never blocks) a Tier-2 close-out
  whose current NFT holder is sanctioned (`LibConsolidation.sol:108-118`),
  so after a clean-holder transfer to a flagged transferee, `loan.borrower`,
  the `vpfiHeld` custody, and the lien all still point at the FORMER
  holder's vault at terminal time. Running the normal release there frees
  the rebate as withdrawable value in the stale vault and consumes the
  claim entitlement — the former holder is paid, the current holder loses
  the rebate. On a `Skipped` result the terminal instead moves the rebate
  into PROTECTED claim-bound custody with the current `ownerOf` recorded
  as the frozen claimant, released only through the fail-closed parked
  lifecycle (authoritative re-screen of the re-resolved holder at release,
  as the migration's parked rows already require). The close-out itself
  still completes — skip-not-block — only the entitlement waits.

- **Both terminal consumers are rewritten, not just the lien.**
  `settleBorrowerLifProper` transfers the matcher and treasury shares from
  Diamond custody today, and `forfeitBorrowerLif` does the same for the whole
  held amount (`:1013-1035`, `:1159-1181`). After migration both must split /
  release / seize from the **vault** source, including the sanctions-safe forced
  move-out path — **and the borrower is RESTAMPED once the release completes.**

  **The release also CONSUMES the claim entitlement atomically.**
  `settleBorrowerLifProper` writes the same amount to
  `borrowerLifRebate[loanId].rebateAmount` (`LibVPFIDiscount.sol:1013-1014`), so
  a terminal that frees the rebate into the vault **and** leaves that record
  standing pays it twice — the holder withdraws from the vault, then calls
  `claimAsBorrower` and is paid again out of unrelated Diamond custody. Either
  clear the claim record in the same call, or keep the value under protected
  custody and let the claim consumer pull it exactly once. Freeing it in place
  while leaving the claim is the one combination that double-pays.
  A proper close with a non-zero rebate removes the matcher and treasury shares
  from the vault and releases the whole `vpfiHeld` tier exclusion, which leaves
  the rebate as newly free, tier-BEARING VPFI in that vault. Updating the two
  counters does not touch the holder's cached tier or staking checkpoint, so
  without a restamp the borrower stays priced and reported as though the rebate
  were still excluded, until some unrelated later mutation happens to correct it.
  Same omission as the intent-withdrawal restamp, one terminal later. Migrating the custody without these leaves each terminal
  spending unrelated Diamond VPFI or reverting.
- **Completion is provable on-chain; no off-chain census is required.** An
  earlier revision said there is no set to walk and made option 2 depend on a
  frozen census. **That was wrong.** Loan ids are allocated `++s.nextLoanId` and
  the source states the valid range is `[1, nextLoanId]` with loans never
  deleted (`LoanFacet.sol:277`, `:1386-1393`); reward entries have
  `nextRewardEntryId` over a sequential mapping (`LibVaipakam.sol:3486-3491`).
  So under the pause, a **paginated migration snapshots each high-water mark,
  scans every id across transactions, migrates the matching rows, and proves
  completion when its cursor passes the snapshot** — including proving an empty
  range empty. That is independently verifiable, which an off-chain census is
  not. Prefer it.

**2. `fallbackSnapshot` custody — and the PRODUCERS change, not only the
migration and the consumers.**

⚠️ **An earlier revision of this slice referenced a "lien-at-fallback rule" it
never specified**, migrating pre-upgrade rows and rewriting consumers while
leaving `RiskFacet._fullCollateralTransferFallback` and
`DefaultedFacet._fullCollateralTransferFallback` retaining the failed-swap
collateral in the Diamond. So the very next fallback after the scan creates a
**new commingled snapshot** — the reward-drain exposure reopening immediately,
behind an arming gate that was satisfied by a scan whose result the producers
then invalidate.

**Both creation paths return the collateral to the borrower's vault and
atomically install all four: the lien, the tracked-balance record, the VPFI tier
exclusion (VPFI snapshots only), and the custody discriminator** — the same
quadruple the migration installs, so a migrated row and a freshly created one
are indistinguishable afterwards. That is what makes the scan's completion
durable rather than a snapshot of one moment.

- **Every consumer moves to the new source**, not the claim path alone:
  `ClaimFacet`, internal matching (`RiskMatchLiquidationFacet._settleLeg` and its
  auto-dispatch entry), the cure path in `AddCollateralFacet`, backstop, retry,
  and full repayment. Otherwise a fallback loan resolved through any of them
  reads or pays the snapshot as Diamond-held collateral while the tokens sit
  liened in the vault — reverting, or spending unrelated Diamond custody.

  **Forced withdrawals need the sanctions-safe MOVE-OUT path, which the Diamond
  branch never needed.** Every newly vault-backed consumer reaches
  `vaultWithdrawERC20`, whose `getOrCreateUserVault` rejects a sanctioned vault
  owner unless the exact-address move-out exemption is armed
  (`VaultFactoryFacet.sol:254-263`). The current Diamond-custody branch has no
  borrower-vault gate at all, so a borrower who becomes sanctioned **after** the
  snapshot is migrated could otherwise **block lender recovery indefinitely** —
  the migration handing them a veto they never had.

  So each forced fallback withdrawal uses the pinned move-out path, while any
  borrower **residual** stays frozen or screened. Recovery for the lender must
  not depend on the borrower's status; only what the borrower would keep does.

  **Each consumer also gets its COUNTER transitions specified, not just a new
  custody source.** The migration liens the FULL snapshot in the vault, so
  `vaultWithdrawERC20` refuses every one of these withdrawals until the matching
  `s.encumbered` is released — "read the vault instead" on its own makes all of
  them revert. Concretely: a **partial** match decrements the lien, and (VPFI
  snapshots only) the tier exclusion, by **exactly the consumed slice**; a
  **cure** removes the exclusion **without** re-adding the snapshot to a
  collateral lien that `_cureFallback` has already completed. Get either wrong
  and the consumer either reverts or leaves a phantom counter that strands a
  later withdrawal — the migration's own failure mode, relocated to the exit.
- *(Retired as a migration step, O1 = A (2026-10-07): no chain that runs slice 2
  carries a pre-slice row to migrate. Its create-if-absent rule survives: the
  fallback producer re-creates the lien exactly this way. See the S2b LANDED
  note below.)*
  **Migration uses CREATE-IF-ABSENT: it adds to a live lien and creates one
  where none exists — never replaces.** An earlier revision said "never creates",
  which inverts into a fund-safety hole on the **common** row: the fallback path
  calls `releaseCollateralLien` (`RiskFacet.sol:2138`), so a `FallbackPending`
  loan with no post-fallback top-up has **no active lien at all**. Implemented
  literally, the migration would move the full snapshot into the borrower's vault
  and add nothing to `s.encumbered` — immediately withdrawable, before cure or
  liquidation. `LibEncumbrance.incrementCollateralLien` already has exactly these
  semantics (`:192-203`), so the rule is "call it", not "guard it".

  A pre-upgrade `FallbackPending` loan **may** also carry a live vault lien for
  non-curing top-ups — `AddCollateralFacet` increments it precisely so the top-up
  "is not drainable before a later cure" (`:189-198`), and `_cureFallback` folds
  the restored snapshot in with its own increment. So a migration that creates
  the lien from the snapshot amount either reverts on the existing row or
  **discards the top-up reservation and makes that collateral withdrawable**.
  The scan adds only the migrated snapshot amount to the existing lien, and only
  that amount to the tier exclusion.
- *(Superseded for the producer, and retired as a migration rule under O1 = A:
  S2b takes this bullet's own second option, "an explicit final restamp after
  both mutations". The producer deposits with no tier rollup, and the one tier
  sync at the fallback-entry transition installs the exclusion and restamps
  once, so the tier never dips.)*
  **Install the exclusion BEFORE the vault credit** (VPFI snapshots), exactly as
  the `vpfiHeld` migration requires. `vaultCreditFromDiamondERC20` performs its
  tier rollup immediately after the transfer (`VaultFactoryFacet.sol:549-557`),
  so an implementation can reasonably read the helper's built-in rollup as
  satisfying the generic "PLUS restamp" above, then add
  `frozenVpfiOwedByVault` afterwards — leaving the cached tier and staking
  checkpoint counting the owed snapshot while every stored counter looks right.
  Exclusion-before-credit, or an explicit final restamp after both mutations.
- **The tier exclusion applies ONLY when the snapshot is VPFI.**
  `fallbackSnapshot` can hold arbitrary collateral, so adding every snapshot
  amount to `frozenVpfiOwedByVault` would charge a USDC or WETH figure — in that
  token's own decimals — against the borrower's VPFI tier, suppressing unrelated
  tier and staking credit and making the later exclusion release meaningless.
  For a non-VPFI snapshot only the **lien and the tracked-custody record** move:
  there is no VPFI tier to protect, so there is nothing to exclude.
- **Non-tier-bearing lien PLUS restamp (VPFI snapshots), same two-counter shape
  as slice 1**, and
  the case here is stronger: a fallback snapshot has already allocated lender
  and treasury shares, so an ordinary lien grants the borrower tier and staking
  credit on value owed to somebody else, for the whole life of the snapshot. The
  current path withdraws and explicitly restamps the reduced balance
  (`RiskFacet.sol:720-737`) — F preserves that effect, not merely the accounting.
- **Every custody move records the deposit in `protocolTrackedVaultBalance`,
  atomically.** Moving a snapshot from the Diamond into the borrower's vault is
  not only a transfer: `vaultWithdrawERC20` decrements that counter and
  **underflows loudly when no matching deposit was recorded** — its own NatSpec
  calls that "an accounting bug somewhere upstream". So a migrated row whose
  tokens and lien are both correct would still be unable to release collateral,
  and the failure would surface at a consumer rather than at the migration. The
  scan therefore goes through the Diamond-funded vault-credit chokepoint, or
  records the deposit for the exact user, token and amount in the same
  transaction as the custody move.
- *(Retired in this form, O1 = A (2026-10-07). The discriminator exists, defined
  once: an active snapshot whose total differs from the loan's vault-held
  fallback row. It routes a pre-slice row to a refusal by name
  (`FallbackCustodyNotVaultHeld`), never to a Diamond branch.)*
  **Pre-upgrade rows get a custody-SOURCE discriminator before any consumer is
  switched.** Existing snapshots already hold their collateral in the Diamond
  (`RiskFacet.sol:1884-1917`, `DefaultedFacet.sol:846-877`); the
  lien-at-fallback rule governs only later fallbacks. Switch consumers first and
  every existing row either pulls vault funds nobody deposited, or keeps the
  Diamond branch this slice exists to delete.
- *(Retired, O1 = A (2026-10-07): every chain that runs slice 2 is a fresh
  deploy, so no pre-slice row exists to protect, and there is no paused
  migration and no arming gate waiting on one. Kept as the record of why the
  in-place route was not taken.)*
  **The discriminator routes consumers; it does NOT protect the tokens.** A
  pre-upgrade row stays commingled for as long as it waits to be consumed, so a
  reward claim can drain it before any consumer reaches the discriminator at
  all.

  **So these rows take the paused migration, and that is now the only option
  here.** An earlier revision also offered "seed them into slice 1's remainder
  bound" — a bound slice 1 no longer defines: the census/remainder framing was
  replaced by the paginated exhaustive scan when the sequential-id correction
  landed, and nothing else introduces a counter a fallback consumer could
  decrement. That branch was unimplementable as written, and worse, it named an
  arming gate it could never satisfy.

  Fallback rows are enumerable on the same terms as slice 1's — a snapshot is
  keyed by `loanId`, and `[1, nextLoanId]` covers them — so the same paused
  paginated scan migrates them, with the same completion proof. **Arming waits
  on that scan.**

> **S2a LANDED (local build, 2026-10-07): host split only, custody unchanged.**
> Recorded on the build-first local stack, ahead of review. S2a changes no
> behaviour and moves no custody; the quadruple this slice requires (vault
> deposit, lien, tracked-balance record, VPFI tier exclusion) lands in S2b.
>
> - **What S2a does.** A new Diamond-internal `FallbackCustodyFacet` becomes the
>   one home of the fallback-custody flows. `enterFallback` replaces the two
>   copies of `_fullCollateralTransferFallback`: RiskFacet and DefaultedFacet now
>   self-call it when every swap adapter fails. `retryFallbackSwap` takes
>   ClaimFacet's retry swap and its soft-fail adapter loop;
>   `disposeFallbackCustody` takes ClaimFacet's in-kind distribution. The view
>   `getFallbackCustody` reports `(vaultHeld, legacyDiamondHeld)`, which in S2a is
>   `(0, the active snapshot's total)` because nothing is vault-held yet. The
>   retry distribution, the `retryAttempted` stamp and `ClaimRetryExecuted` stay
>   in ClaimFacet. The mutators are gated to the Diamond's own self-calls and take
>   no reentrancy guard of their own, since every caller already holds the
>   Diamond's guard. Storage writes happen in the same order, and the events,
>   token movements and every revert that carries data are the same (an inner
>   revert with no data now surfaces as the 4-byte zero selector at the
>   self-call); the three fallback events are
>   re-declared byte-identical, so their topic hashes do not change. The
>   collateral still rests in the Diamond. No storage is
>   added. The facet is registered like any new facet, and the hand-built test
>   Diamonds that reach these paths cut it.
>   A dedicated cell (`FallbackCustodyFacetGateTest`) pins the gate: each
>   mutator refuses any outside caller (the loan's own parties and the admin
>   included) with `OnlyDiamondInternal`, and the same entry succeeds with the
>   Diamond as the caller. It matters because the in-kind split has no state
>   precondition of its own: it pays the snapshot's slices on every call, and
>   only its caller checks and clears the snapshot. S2b changes that entry's
>   signature, so the cell must follow it.
> - **Why split first.** RiskFacet had about 67 bytes of EIP-170 headroom, and the
>   producer was written out twice. Slice 2 grows every one of these flows.
>   Splitting before the behaviour change gives slice 2 one producer to change
>   instead of two, and keeps the S2b diff to the custody rule alone (owner rule:
>   a clean host split before byte-shaving).
> - **Owner decisions, 2026-10-07**, taken on the slices 2–3 implementation
>   brief:
>   - **O1 = A: fresh deploy only.** Every chain that runs slices 2–3 gets a fresh
>     deploy. There are no version-0 branches. Under slices 2–3 a consumer that
>     meets a pre-slice row fails closed (`FallbackCustodyNotVaultHeld` for this class,
>     `IntentCustodyNotVaultHeld` for intents) instead of paying it from the
>     Diamond. So the migration bullets of this slice and of slice 3, and slice
>     0's reconciliation for these two classes, describe work that will not be
>     built. They stay as written until the slices 2–3 docs pass retires them.
>     The census section's second no-op condition ("the prospective custody
>     changes are already deployed on that chain") holds by construction on a
>     fresh deploy. The in-place alternative (A') is not taken. It needed a
>     determinate-zero, all-asset census read after a finalized pause, and it
>     needed O5 (ii) (the lock in the reentrancy guard), because a Diamond
>     contract cannot be replaced in place.
>   - **O5 = (i): the slice-3 fill lock is enforced in `VaipakamDiamond.fallback`.**
>     While the lock is held, the Diamond admits only its own self-calls and
>     `postInteraction`. That covers every entry: guarded and unguarded
>     mutators, views and `multicall`. It also lets the lock open before the pull,
>     as slice 3 requires ("set before the pull"). It costs one transient load on
>     every Diamond call, adds no facet bytes, and needs a new Diamond contract,
>     which O1 = A provides. Lands in S3b.
>   - **O6: pause stops fills.** The fill pre-hook is pause-gated for both order
>     kinds (swap-to-repay and buyback). Pull-at-use puts a vault outflow inside a
>     third-party transaction, and an emergency pause must be able to stop it. The
>     cost: fills revert while paused, and orders stay live until their deadline.
>     The text of slices 0 and 3 that relies on the hooks not being pause-gated
>     describes the code before S3b. Lands in S3b.
> - **Build order** (local stack; compile checks and targeted suites only; no
>   deploy until the programme ends):
>   1. **S0**: #2141's `DiamondCustodyAttribution` invariant suite, on the code as
>      it stood before S2a. Per asset, the Diamond's balance equals the protocol
>      ledgers plus the user custody still known to rest there, less at most two
>      wei of unowned rounding per partial internal-match leg (K5, removed in
>      S2b). It lands green.
>      The strict form (user-custody term zero) is recorded failing, as proof
>      that it can fail.
>   2. **S2a**: this host split.
>   3. **S2b**: custody moves into the borrower's vault. This step adds the
>      storage append, the row primitive and its move event, every consumer, the
>      tier-exclusion clause, the helper redefinitions, the fixture rewrites and
>      the slice-2 cells. The strict term turns on for this class.
>   4. **S2c**: DefaultedFacet's missing VPFI restamp, in its own commit.
>   5. **S3a**: the fork cell and the slice-3 fill cells (the faithful
>      limit-order mock and the callback token already land with S0).
>   6. **S3b**: pull at use, with the fill lock (O5 (i)) and the pause gate (O6).
>      This step also adds the exact-amount checks and the bit-invalidator teardown
>      check. The strict term then covers intents.
>   7. **S4**: the mutation runs. Each must turn its named invariant red.
>   8. **S5**: the remaining work. This covers the ABI export, the
>      `RedeployFacets` custody-boundary refusal (its selector getter and parity
>      case landed in S2a; the refusal must key on a selector or marker that first
>      exists at S2b, not on `getFallbackCustody`, which S2a already routes), the
>      census changes, docs and release notes, and the #2141
>      comment.
> - **Functional specs: none for S2a.** It is behaviour-identical, and S0 is a
>   test. The intended-behaviour rule (no user asset rests in protocol custody
>   across transactions) enters `docs/FunctionalSpecs/` with S2b and S3b, which
>   change behaviour.

> **S2b LANDED (local build, 2026-10-07): fallback custody is vault-held
> under a lien.** Recorded on the build-first local stack, ahead of review. The
> quadruple this slice requires (vault deposit, lien, tracked-balance record,
> VPFI tier exclusion) now ships with the custody discriminator, and the Diamond
> keeps none of the fallback collateral between transactions.
>
> - **One producer, in the order that keeps the tier from dipping.**
>   `FallbackCustodyFacet.enterFallback` computes the entitlements and writes the
>   snapshot and both claim rows as before. Then one private routine (shared
>   with the retry restore, so custody always goes back into the vault one way)
>   deposits the collateral the caller withdrew into `loan.borrower`'s vault
>   through the pinned receive path (`LibSanctionedLock.depositLocked`: transfer
>   and tracked-balance record, no tier rollup), credits the new per-loan row
>   `fallbackVaultCustody` (`Entered`), re-creates the collateral lien for it
>   (`incrementCollateralLien`, create-if-absent), and requires the row to equal
>   the snapshot total (`FallbackSnapshotMismatch`). Only then does the entry
>   terminalize Active→FallbackPending, whose single tier sync installs the
>   exclusion and restamps once (the notifies before it are no-ops, the loan
>   being still Active). This is the exclusion bullet's second option ("an
>   explicit final restamp after both mutations"), not exclusion-before-credit.
> - **One row, one move event, one notify rule.** `LibFallbackCustody` owns the
>   row: its reads (`held`, `snapshotTotal`, `isLegacy`, `requireVaultHeld`) and
>   its only writers (`credit`, `debit`, `returnToPledge`, each refusing a move
>   kind that is not its own). Every writer updates
>   the row, emits `FallbackCustodyMoved(loanId, move, counterparty, asset,
>   amount, custodyAfter)` and re-derives the tier exclusion through
>   `LibEncumbrance.notifyTierExclusion`, the one notify rule every per-loan
>   encumbrance mutator already uses (promoted from private), so no call site can
>   forget it. Ten move kinds: `Entered`, `ToTreasury`, `ToLender`, `ToBackstop`,
>   `RetainedForBorrower`, `RetryPulled`, `RetryRestored`, `MatchToLender`,
>   `MatchToMatcher`, `ReturnedToPledge`. The event is tagged
>   `state-change/loan-mutation` and allowlisted in the indexer's event-coverage
>   check: it is custody provenance, the loan's status still derives from the
>   status events, and surfacing it is deferred.
> - **The discriminator, defined once.** A row is legacy when the snapshot is
>   active and its total differs from the row. A snapshot a partial match scaled
>   to zero stays active with total and row both zero, so "row zero" is not the
>   test. Under O1 = A a legacy row fails closed at every consumer with
>   `FallbackCustodyNotVaultHeld`; no migration code exists. `getFallbackCustody`
>   reports `(row, legacy ? snapshotTotal : 0)`.
> - **Every consumer reads the vault row.** Each slice that leaves the vault is
>   debited from the row and the lien before it moves, through the forced
>   move-out path, so recovery for the lender never depends on the borrower's
>   status. In kind (`disposeFallbackCustody(loanId, lenderSliceOwner,
>   lenderMove)`): the treasury slice goes vault to treasury, the lender slice
>   vault to the lender's vault (or the backstop's, `ToBackstop`), and the
>   borrower slice stays in place as the residual claim's lien. The snapshot is
>   read, never mutated, the amounts are returned, and a zero row
>   short-circuits. Retry: the pull checks the Diamond's balance delta exactly
>   (`FallbackRetryShortDelivery`), the soft-fail adapter loop is kept, and a
>   failed retry restores vault, row and lien in the same transaction.
>   *(Superseded by #2440: the retry no longer refuses a short pull. Like every
>   forced close-out it acts on what reached the Diamond, and a failed retry
>   that restores less than it pulled absorbs the difference from the
>   borrower's slice first, then the treasury's, then the lender's, so the row
>   still equals the snapshot. `FallbackRetryShortDelivery` is deleted.)* The
>   backstop absorb warehouses the lender slice that dispose returned; the old
>   re-lien would double-lien and is deleted. Cure by top-up and the
>   full-repayment cure move no tokens: the lien already covers the fallback
>   amount, and `returnToPledge` after the FallbackPending→Active edge zeroes the
>   row. Internal match: one leg primitive keyed on the PAYING loan debits
>   `MatchToLender` and `MatchToMatcher` and lowers that loan's lien by exactly
>   the moved amount, and the Diamond-custody leg branch is deleted. A full
>   rescue is `returnToPledge`. A partial match rescales the split with the
>   borrower absorbing the floor remainder, so the snapshot total equals the row
>   exactly; the invariant suite's two-wei allowance from S0 is now zero.
> - **Tier and helpers.** One clause in `LibTierExclusion._syncSide`: a
>   FallbackPending loan with VPFI collateral charges the borrower the row.
>   `fallbackTopUp` (the lien in excess of the row) is the one home of the
>   top-up figure, and `hasActiveFallbackTopUp` reads it. That is load-bearing:
>   with the snapshot liened, the old `lien > 0` test would read every fallback
>   loan as topped up and switch off backstop absorb.
>   `internalMatchableCollateral` returns the row.
> - **Refresh boundary.** `RedeployFacets` refuses a target Diamond that does
>   not route the S2b `disposeFallbackCustody(uint256,address,uint8)`
>   (`PredatesVaultHeldFallbackCustody`, checked before any broadcast). Its
>   curated family carries neither AddCollateralFacet nor RepayFacet, which on
>   the old rule would pay a cure out of the Diamond's shared balance a
>   second time and lien it twice. Keying on the routing of
>   `getFallbackCustody` would not see this boundary: the S2a host split
>   already routes that view, with the Diamond-held meaning.
> - **Cells and invariants.** F1 to F17 and F19 to F21 in `FallbackCustodyTest`;
>   #2141's suite now enforces V2 (no user custody rests in the Diamond) for the
>   fallback class and V3 (each fallback row agrees with its snapshot and its
>   lien), with V2's intent class still recorded red until S3b.
> - **Retired by this landing, in place:** this slice's migration bullets above
>   and slice 0's fallback-class reconciliation, under O1 = A.
> - **Residual risks.** An issuer blacklist of the borrower's vault strands the
>   lender and treasury slices. A mandatory vault upgrade delays the lender's
>   claim but cannot veto it, since anyone may upgrade any vault. Mirror tiers
>   lag after the local restamps. The RL-2 retention ledger understates a VPFI
>   borrower whose collateral makes a fallback round trip: the liquidation's
>   pull before the failed swap, and a failed retry's pull, each emit
>   `VaultVpfiDebited`; the return has no credit counterpart, and the ledger
>   never re-inflates. That is observability only, inside RL-2's
>   conservative-lower-bound rule, and is documented in
>   `apps/indexer/src/rewardLoopLedger.ts`.
> - **Functional specs.** ProjectDetailsREADME now states the owner rule (no user
>   asset rests in protocol custody across transactions), the vault-held
>   fallback custody, the FallbackPending tier clause, the residual risks and
>   the fallback test expectations. The audit records the open intent-class
>   divergence (slice 3), the forced-close restamp propagation question and the
>   non-VPFI lender-leg reservation wording.

> **S2c LANDED (local build, 2026-10-07): DefaultedFacet's VPFI restamp.** One
> broadcast-free restamp of the borrower after the ERC-20 collateral branch
> covers both the swap and the in-kind withdrawal (cells F18 and F18b,
> `DefaultedRestampTest`). It is local on purpose: a permissionless time-based
> default must not inherit the cross-chain push's budget revert. RiskFacet's
> existing restamp still broadcasts; the inconsistency is recorded in the
> code-vs-docs audit and not changed here.

**3. The intent class — via the `preInteraction` pull point.**

- **Lien decrement, pull, and VPFI restamp are ONE atomic step** inside
  `preInteractionImpl`, **executed under the pinned sanctions-safe MOVE-OUT
  exemption** — the same wrapper the existing settlement already uses so a
  post-commit flag cannot brick completion
  (`LibSwapToRepayIntentSettlement.sol:149-157`). The new pull goes through
  `vaultWithdrawERC20`, whose vault resolution rejects a sanctioned owner
  (`VaultFactoryFacet.sol:253-264`), so without the wrapper, moving custody into
  the vault introduces a sanctions-dependent fill failure the Diamond-custody
  order never had — a borrower flagged after committing would strand the fill,
  and the LOP retry with it. `commitSwapToRepayIntent` calls
  `LibConsolidation.restampUserVpfi` right after its withdrawal because
  `vaultWithdrawERC20` only moves the tracked balance
  (`SwapToRepayIntentFacet.sol:553-563`); move the withdrawal without the
  restamp and the borrower keeps tier and staking credit on sold VPFI.
- **`preInteraction` needs the reentrancy guard it does not have.**
  `commitSwapToRepayIntent` carries `nonReentrant`; `IntentDispatchFacet.preInteraction`
  does not, while `postInteraction` does. The new hook decrements a lien and then
  makes an external token transfer through the vault, so a callback-capable or
  later-upgraded collateral token could reenter another Diamond entry while the
  commit is live and its lien already zero — including a liquidation path
  force-cancelling that same commit. **Guard it with the fill-state lock
  specified immediately below.** An earlier revision of this bullet said "guard
  the hook, or route the mutation through an equivalently guarded self-call" and
  left that instruction standing after the correction beneath it — both of those
  release when the call returns, so an implementer following the normative
  sentence still leaves the LOP transfer window open. The prescription itself had
  to change, not merely acquire a caveat under it.

  ⚠️ **A function-scoped `nonReentrant` is NOT sufficient, and an earlier
  revision of this bullet asked for one.** The modifier releases when
  `preInteraction` returns — before the LOP performs its maker-asset transfer and
  before it calls `postInteraction`. The dangerous window is exactly that gap:
  the lien is already zero, the commit is still live, and a callback-capable
  collateral token can reenter the Diamond during the LOP's own transfer. Adding
  the modifier would have protected the vault withdrawal and left the state
  inconsistency it was added to prevent.

  So: a **fill-state lock set before the pull and cleared by `postInteraction`**,
  with the post hook explicitly permitted to run while it is held — a
  transaction-spanning state-machine guard rather than a function-scoped one.
  Every other Diamond entry that could observe a live commit with a zero lien
  must respect it, the force-cancel liquidation path most of all. Callback-token
  test required, and it must reenter **during the LOP transfer**, not during the
  hook, or it passes against the insufficient guard.
- **Keep the balance-delta check, at the new location.** The commit path does not
  trust `vaultWithdrawERC20`: it measures the Diamond's balance delta and rejects
  anything other than `loan.collateralAmount` before using it as `makingAmount`
  (`:523-553`). Specifying only "pull the full amount" drops that invariant, and
  a fee-on-transfer or behaviour-changing collateral token would then deliver
  less than the signed making amount — with the LOP taking the shortfall from
  unrelated same-token Diamond custody. Re-measure in the hook; revert unless the
  delta equals the committed amount exactly.
- **Every teardown path moves too.** Borrower, expired and force-cancel routes all
  reach `_teardownCommit`, which transfers `commit.custodialCollateral` from the
  Diamond back to the vault and then increments the lien (`:905-944`). For a
  vault-held commit that is wrong twice over — it spends Diamond funds it should
  not have and re-liens value that was never unliened. Rewrite them, or branch
  them on the custody version.
- **Live commits need a cutover.** A commit predating the upgrade has already
  decremented its lien and withdrawn `custodialCollateral` (`:529-553`), so the
  new hook would withdraw a second time and its fill would revert with the
  original custody stranded. The cutover rule is **the per-commit
  custody-version branch, and nothing else**: every commit records its custody
  version at creation (live pre-upgrade commits are version 0 by absence),
  and every fill hook and every teardown path branches on the COMMIT'S OWN
  version — a version-0 commit runs the original Diamond-custody fill,
  balance-delta check, and `_teardownCommit` transfer exactly as written,
  to its natural terminal; only commits created after the upgrade take the
  vault-pull path. **The one sanctioned exception is the ARMING migration**:
  the arming path may move a surviving version-0 commit's collateral into
  the protected holder, and that ceremony STAMPS a distinct HOLDER-MIGRATED
  version atomically with the custody move — fill and teardown branch on it
  to the holder-aware pull, because running such a commit as version 0
  would have the LOP transfer revert (the Diamond no longer holds the
  collateral) or consume unrelated same-token Diamond custody. Outside
  that stamped ceremony no live commit is migrated, paused, or re-routed —
  the double-withdrawal above is precisely what applying the new path to an
  old commit does. The discriminator is ALWAYS the commit's stamped
  version, never the upgrade time or a drain ceremony; the migration is
  the only operation that ever changes a stamp, and it changes the custody
  in the same transaction.

  ⚠️ An earlier revision of this bullet also offered "a paused cutover gated on
  `intentLiveCommitCount == 0` after cancellation/drain", with the withdrawal
  stated only in the paragraph beneath it — so the bullet an implementer follows
  still named an unperformable ceremony. Removed from the bullet itself.

  **Why the zero-count option is impossible, retained because it is the kind of
  thing that gets re-proposed:** The zero-count alternative
  is withdrawn because it cannot actually be performed. Draining requires
  cancellation, and `cancelSwapToRepayIntent` is `whenNotPaused`
  (`SwapToRepayIntentFacet.sol:709-743`) while the LOP hooks are **not**
  pause-gated. So pausing first blocks the very cancellations the drain needs,
  and draining first leaves a window in which a new commit can be created — a
  race with no gate available to close it. "Provable zero count" assumed a
  ceremony the pause modifiers do not permit.

  The discriminator has none of that: old commits keep the old custody path, new
  ones take the hook, and the old branch is deleted once the count reaches zero
  on its own.

  ⚠️ **And the count itself needs an OPENING BALANCE.** The live pre-upgrade
  commits bypassed its increment path, so a newly appended counter reads zero
  while their `custodialCollateral` is still commingled — and the arming gate
  passes vacuously on day one. `intentLiveCommitCount` cannot substitute, since
  it also counts buyback and new vault-custody commits. So the old-version count
  is **initialized from a paused scan or a precisely versioned snapshot, and
  arming stays blocked until that initialization is finalized** — the same
  opening-balance rule as the era counters, and for the same reason.

  ⚠️ **But "on its own" can be NEVER, and completion must not pretend
  otherwise.** An abandoned pre-upgrade order's `custodialCollateral` stays in
  the Diamond until someone fills or cancels it — expiry alone executes no
  teardown — so slices 1–3 have **not** removed all user value from the shared
  balance while any old-version commit survives. So the **old-custody count is
  tracked explicitly, and both the "slices complete" claim and ARMING carry it
  as a gate**: either the count reaches zero (through fills, cancellations, or
  an operator-driven cancel-and-recreate sweep of abandoned orders), or the
  residual commits' custody is MOVED into the protected contract's INTENT
  attribution row (the third option once listed here — the "global
  outbound-reserve primitive" — is WITHDRAWN as undefined, per the gate
  rule below: no invariant, no debit sites, no terminal; a gate option
  that exists only in its own sentence arms over drainable collateral).
  (An earlier revision offered "folded into the delivered bound's
  accounting as a recorded, decrementing exclusion" here — retired by the
  rule below: the exclusion is consulted only by reward consumers, so
  payroll spends the collateral straight through it. An exclusion no
  outflow path enforces is a label, and a gate must not accept one.)
  Declaring F complete over an unbounded
  residual is the status-claim failure this programme has already recorded
  twice. Same shape as slice 2's fallback rows — the second time that
  pattern has turned out to be the answer here, which is itself a reason to
  reach for it first.
- **The fill test is a PREREQUISITE of this slice, not a follow-up.** It does not
  exist today (see §5b), and this slice's correctness rests on ordering,
  full-amount pull and transaction-wide rollback — none of which is currently
  asserted anywhere for the swap-to-repay branch.

> **S3 LANDED (local build, 2026-10-07): the intent lot is pulled at use.**
> Recorded on the build-first local stack, ahead of review.
>
> - **S3a** landed the fill test this slice named as its prerequisite:
>   `SwapToRepayIntentFillTest` drives a commit through a whole LOP fill in one
>   transaction (`MockLopFill`, from S0), with a fork cell (I0f) checking the
>   mock's order hash and bit invalidator against the deployed LOP v4.
> - **The commit moves nothing.** No lien decrement, no withdraw, no restamp:
>   the order hashes `makingAmount = lot`, the aggregate allowance grows by the
>   lot, and the record stores `makerAmount = lot` with `custodialCollateral =
>   0`. That field is now the old-custody stamp: nothing on this source writes
>   it, `getIntentCustody(loanId)` reports it for the census, and a non-zero one
>   is refused by name (`IntentCustodyNotVaultHeld`) at the pre-hook and every
>   teardown (O1 = A).
> - **The pull is the one atomic step this section asks for.**
>   `preInteractionImpl(orderHash, makingAmount)` checks the making amount
>   equals the lot, then decrements the lien by the lot, withdraws it from
>   `loan.borrower`'s vault through `LibSanctionedLock.vaultWithdrawERC20MoveOut`
>   (the pinned move-out exemption), requires the Diamond's balance to rise by
>   exactly the lot, restamps a VPFI holder broadcast-free (D16), and emits
>   `SwapToRepayIntentLotPulled`.
> - **The fill lock (O5 = (i), O3).** `LibFillLock` keeps the order hash in a
>   transient slot. `IntentDispatchFacet.preInteraction` acquires it FIRST, for
>   both order kinds, before any dispatch and so before the pull;
>   `postInteraction` releases it first (only its own order's lock), then takes
>   the reentrancy guard for the settlement. `VaipakamDiamond.fallback` refuses
>   every entry while it is held except the Diamond's own self-calls and the
>   post-hook selector. The pre-hook is `whenNotPaused` (O6).
> - **The settlement is exact.** `postInteractionImpl` requires the making
>   amount to equal the lot and the principal delivered to equal the taking
>   amount (`IntentDeliveredMismatch`, S1-10); the residual branch is gone
>   (always zero for a no-partial order) and the fill event reports 0 there.
> - **The teardown moves nothing**, and its already-filled check reads
>   `bitInvalidatorForOrder` at the order's nonce instead of the remaining-amount
>   slot a bit-invalidator order never writes (K10). That closes #658 for every
>   commit.
> - **Tests.** Cells I0–I15 in `SwapToRepayIntentFillTest`; the pranked two-call
>   fills in `SwapToRepayIntentFacetTest` and two buyback cells became one-call
>   fills (`LibOneTxSwapFill`, the existing `LibOneTxBuybackFill`), because the
>   lock, like the principal baseline, lives in transient storage; the custody
>   invariant enforces V2's intent class.

> **S3e — the borrower's vault is the order's maker (owner decision 2026-10-09).**
> Found by the whole-stack review before Codex: with the Diamond as the 1inch
> order's maker and the lot pulled only inside the fill, the maker holds none of
> the lot at rest, and 1inch's orderbook lists such an order as one whose maker
> has "insufficient approval or balance for the full remaining amount" (its
> status 2). Resolvers that take only fillable orders (status 1) would skip every
> Vaipakam auction. Funds were never at risk; discoverability was. Options put
> to the owner: the vault as maker (chosen), the protocol keeper filling the
> orders itself, the lot resting in the Diamond as a ratified exception to #2141,
> or verifying on the first mainnet deploy. The owner also pointed at
> VpfiRecyclingCompletionPlan for a solution: its answer to #1566 is custody held
> in a dedicated, Diamond-gated container rather than in the Diamond's own
> balance (`RewardCustodyHolder`). The borrower's vault is exactly such a
> container — per user, owned by the Diamond, released only by it — and it
> already acts as an order's maker: for a Seaport prepay listing the vault is
> the offerer, answering ERC-1271 by asking the order's registered validator.
>
> - **The maker.** The order's maker is `loan.borrower`'s vault; its receiver
>   stays the Diamond, and the extension still names the Diamond as the pre- and
>   post-interaction listener. The lot never enters the Diamond: the LOP moves
>   it from the vault straight to the taker. The orderbook sees the vault
>   holding the lot and the LOP approved for it, so the order reads as fillable.
> - **The signature.** The commit registers the order hash on the vault with
>   the Diamond as its validator (`registerListingOrderHash`, the same registry
>   the Seaport listings use). The vault's ERC-1271 asks the Diamond
>   `isOrderValid(hash)` (a new `IntentDispatchFacet` selector), which answers
>   from the commit registry and only for the vault that owns the commit. The
>   Diamond no longer signs swap orders itself; its own `isValidSignature` keeps
>   serving buyback orders, whose maker is still the Diamond. A nested fill is
>   still refused: the inner order's vault asks the Diamond mid-fill, and the
>   fill lock refuses the read.
> - **The allowance.** The commit raises the vault's exact ERC-20 allowance to
>   the pinned LOP by the lot (`approveERC20`, a new Diamond-only vault
>   function); a fill consumes it as the LOP's transfer; a teardown lowers it by
>   the lot. The vault's allowance is the sum of its live commits' lots. The
>   Diamond-level aggregate allowance is no longer kept for swap lots (the
>   buyback's own aggregate is unchanged).
> - **The fill.** The pre-hook acquires the fill lock first (unchanged), checks
>   the order and the making amount, then does the bookkeeping the LOP's
>   transfer needs, as one step: the lien drops by the lot, the vault's tracked
>   balance records the outflow through the one place that records vault
>   debits (`VaultFactoryFacet.recordVaultOutflowERC20`, a new Diamond-internal
>   selector, with the withdrawal's lien guard and its `VaultVpfiDebited`
>   event), a VPFI holder is restamped broadcast-free, and the vault's balance is
>   snapshotted. The post-hook releases the lock, requires the vault to have
>   dropped by exactly the lot and the Diamond to have received exactly the
>   taking amount, settles as before, and revokes the hash on the vault. The
>   event `SwapToRepayIntentLotPulled` keeps its name and gains the vault and
>   the taker.
> - **Exactness moves to the vault.** The check that used to require the
>   Diamond to receive exactly the lot now requires the vault to give up exactly
>   the lot, which is what keeps the vault's tracked balance true. A token that
>   takes more or less than the lot from the vault fails the fill; a token that
>   charges its fee to the receiver now costs only the resolver who chose to
>   fill, since the protocol's books are no longer on that side. The intent
>   token allowlists are still meant to admit exact-transfer tokens only.
> - **A mandatory vault upgrade still holds the fill.** The outflow record
>   resolves the vault through the same read-only resolver the protocol-payout
>   credits use (an existing vault on a current implementation), so a fill
>   waits for a mandatory upgrade exactly as the S3 vault withdraw did, until
>   anyone runs `upgradeUserVault`. The commit and the teardown read the vault
>   directly, as the Seaport listing wiring does: the commit moves nothing, and
>   the teardown only withdraws the vault's signature and allowance.
> - **The teardown** revokes the hash on the vault and lowers the allowance;
>   no LOP cancel is needed (only the maker could send one), because without
>   the registration the vault's ERC-1271 refuses the order. The already-filled
>   check reads the vault's nonce bit.
> - **No screening on any of this.** Every vault address is resolved without
>   the sanctions screen and every vault call comes from the Diamond: the full
>   swap-to-repay is a must-complete close-out (a flagged borrower's commit,
>   fill and teardown all run, as since S3b).
> - **What does not change:** the commit moves nothing, the fill lock and its
>   enforcement in the Diamond's entry point, pause, the exact delivered amount,
>   the old-custody refusal, the settlement.
> - **Tests.** `SwapToRepayIntentFillTest` gains I18 (the vault signs for its
>   own live commit only; the Diamond signs no swap order), I19 (the vault's
>   allowance is the sum of its live lots: a teardown lowers it by its own lot
>   and the sibling still fills) and I20 (a mandatory upgrade holds the fill
>   until anyone runs it); I4b is gone with the pull it covered, and I6 now
>   measures the vault.

**4. Closure 1's non-user half — the delivered bound. IN THE ARMING GATE.**

Slices 1–3 remove USER value from the shared balance. They do nothing about
payroll, either buyback state, the routed budgets, or the next owner nobody has
written yet. Since §5b establishes that enumerating those owners cannot be
completed, this slice IS the delivered bound — closure 1's canonical half,
approached from the custody side. (An earlier revision called this and
slice 5 "the same work approached from two sides", which contradicted
slice 5's own definition — closures 2 and 3, independent of the above —
and the sequencing section that runs the three closures in parallel. The
same-work claim is withdrawn; the slice boundaries are as each slice
defines them.)

**Canonical `received` is not inherited from the mirror case, and this slice
CHOOSES its ingress rather than asking an implementer to.** An earlier revision
said "specify the funding event" and admitted it had not been written down,
which leaves the same two failures open: every canonical payout bounded at zero,
or an implementer inventing an unfunded credit.

Base originates rewards and receives no remittances, which is why
`deliveredFreshBound` returns `max` there today.

**THREE credit paths, not one** — an earlier revision named only the first
(stranding every terminal era surplus), and a later one counted two after
the third was already registered below; the concluding invariant says three
everywhere, and this opening list is what an implementer follows:

1. `fundRewardPool` — a transfer, below.
2. **The era-terminal transfer**: an atomic **old-era debit / live-`received`
   credit**, moving a terminal era's unused balance into the active role's
   ledger. It moves **no tokens** — the custody stays where it is held (the
   DEDICATED HOLDER on holder-funded deployments; a historical Diamond-side
   amount only via the provenance-or-replacement rule) and
   merely changes attribution — which is precisely why it needs registering as
   an explicit provenance-bound writer rather than being read as a violation of
   "only `fundRewardPool` credits `received`" — a sentence that is true
   only of TOKEN-MOVING EXTERNAL FUNDING, and says nothing against the
   two registered attribution writers (this transfer and its delayed
   pending-to-live form), which move no tokens and are registered
   precisely so this sentence cannot be read as forbidding them. It
   exists on **both** active
   roles, and the mirror's writer table carries it too.
3. **The delayed pending-to-live recovery credit** — the era-terminal
   transfer's `Detached` form, draining the pending recovery position into
   live `received` once an active era exists. Registered below; omitting it
   from this list is exactly how a conforming implementation strands every
   surplus terminalized while `Detached`.

**Credit — one event, and it is a TRANSFER, not a constant.** `received` on Base
is credited only by an explicit `fundRewardPool(amount)`: an ADMIN-role call that
moves `amount` VPFI **into the DEDICATED CUSTODY HOLDER** (see the custody
rule below — an earlier revision of this sentence said "into the Diamond",
which routes new funding into exactly the shared balance the payroll example
below shows being spent by other ledgers; the holder cannot protect funding
that never enters it) and increments the counter in the same
call, reverting unless the transfer delivers exactly `amount` to the HOLDER
(balance-delta checked against the holder's balance, the same discipline as
the intent hook).

**The ONLY other credits are the era-terminal transfer above and its DELAYED
form — the pending-to-live recovery credit.** A `Detached` terminalization
debits the era into a pending recovery position and credits live `received`
only once an active era exists; that later credit is a **third registered
writer**, provenance-bound to the pending position it drains (it may credit
exactly what that position holds, nothing else) and ordered strictly after the
role transition that creates the active era. An earlier revision registered the
atomic transfer, declared the writer set exhaustive, and left the delayed leg
unregistered — following the contract stranded the pending funds, and following
the branch introduced an unlisted writer. Three writers, each provenance-bound, **and the writer contract's concluding
sentence says THREE** — an earlier revision defined the third writer and left
the conclusion reading "two writers, no third", so an implementer following the
summary would omit the delayed credit and strand every `Detached`-terminalized
surplus in its pending position permanently — an earlier
revision said "nothing else credits it", which rejects the terminal-surplus
disposition the era mechanism requires and strands the remainder.
**Three** provenance-bound writers — `fundRewardPool`, the era-terminal
transfer, and its delayed pending-to-live form — and no fourth. (An earlier
revision of this sentence said "no third" after the third had been defined
above it; the edit correcting that left a dangling "Two writers," in front of
the enumeration of three, so the summary contradicted itself mid-sentence for
a further round. The count is THREE, everywhere this contract is stated.) **The mirror's received-side writer table
carries the same transfer**, for the same reason: it moves attribution rather
than tokens, so a table listing only token-moving writers omits it silently.

**The delivered bound constrains REWARD outflows — nothing else respects
it, so the funding needs CUSTODY, not just arithmetic.** `received − paid`
gates every reward payout, but the tokens behind it sit in the shared
Diamond balance, and the OTHER spenders consult their own ledgers:
`PayrollFacet.withdrawSalary` transfers VPFI on the strength of
`stream.funded` alone (`PayrollFacet.sol:229-245`), never reading
`received`. On the historical state this design explicitly anticipates —
a non-reward ledger already underfunded at cutover — an underbacked
100-token payroll stream simply spends a new 100-token `fundRewardPool`
delivery, while the reward ledger still reports 100 of headroom: the
positive ledger was never the part that could fail, custody was. So
**delivered reward funding lives in DEDICATED CUSTODY** — a
Diamond-owned holder that only the registered reward writers credit and
only reward payouts debit, so no foreign `transfer` can reach it.
**The outbound-primitive chokepoint that stood here as an "acceptable
fallback" is WITHDRAWN as an alternative** — the ratification selects
the dedicated holder, and the two are different custody designs with
different implementation and audit surfaces, so a sentence permitting
either lets an implementation satisfy this paragraph while violating
the ratified choice and re-inheriting dependence on complete coverage
of every present and future VPFI egress. A single outbound primitive
asserting `balance − outflow ≥ outstanding reward reserve` may still be
built as defence-in-depth ON TOP of the holder — never instead of it.
What is NEVER acceptable is per-call-site
discipline: "every other spender remembers to check" is the enumeration
this design exists to refuse, pointed the other way.

**A caller-selected `RecycleSource` tag is not provenance, and the
allowlist must not treat it as such.** A generic `credit(source, …)`
whose enum the caller supplies proves neither the call origin nor a
token ingress — a future path passing an allowed tag compiles, bypasses
the delivered-headroom charge, and publishes recycled backing from
unrelated custody: the compile-and-forget failure by the front door.
Every allowed inflow class therefore gets its **own provenance-verifying
operation** — a dedicated, delta-checked ingress (or attribution
transfer) that DERIVES the source tag from what it verified, rather than
accepting it as an argument at a generic chokepoint. The enum names the
classes; the operations prove membership.

**`VPFI_INTERACTION_POOL_CAP` is explicitly NOT the ingress**, and this is the
distinction the whole inversion turns on. The 69M cap is a **schedule** — an
upper bound on what may ever be paid — so crediting `received` from it would
publish headroom with no tokens behind it, which is the original defect wearing
the new bound's name. The cap stays as an independent ceiling: a payout
satisfies **both** the cap and the delivered bound, and only the delivered bound
is about money.

**Debits — every FRESH outflow, and the transport ones are checked BEFORE the
send:**

| Debit | Where | Amount |
| --- | --- | --- |
| a claim | `RewardClaimFacet._deliverReward` | the **fresh** component |
| expiry / forfeit absorption | the reward-specific operation above (never generic `credit`) | the **fresh** component |
| ordinary remittance to a mirror | `remitRewardBudget` | **`st.fresh`, NOT `st.totalAll`** |
| manual compensation | `RewardCompensationDispatchFacet.remitManualBudget`, non-recovery branch | its fresh amount |
| supplemental compensation | `…remitSupplementalBudget`, non-recovery branch | its fresh amount |

**Three corrections to an earlier revision of this table.**

**(a) The transport debit is `st.fresh`, not the token transfer.**
`remitRewardBudget` sends `st.totalAll = st.fresh + st.recycled`
(`RewardRemittanceFacet.sol:479-481`), and the recycled share is independently
consumed from `recycleBucket`. "Base's bound must fall by exactly what left"
therefore charges recycled value a second time, and a recycled-heavy remittance
would exhaust canonical fresh headroom and block local claims that are genuinely
funded. Note the facet already checks `st.fresh` against `remaining` at `:535` —
the fresh quantity is the one this ledger has always been about.

**(a1b) The delivered-bound EXCLUSION for old intent commits is
accounting, and accounting protects nothing payroll can reach.** Folding a
live pre-upgrade intent's custody into an exclusion satisfies the reward
consumers who consult it and no one else — `withdrawSalary` spends the
shared balance without ever reading it, so the arming gate passes and the
intent collateral is consumed anyway. The gate therefore requires one of:
the old-custody COUNT at zero (torn down), or the commits' custody MOVED
into the protected contract under an INTENT attribution row. An
exclusion no outflow path enforces is a label — **and the previously
listed third option, a "global outbound-reserve primitive", is
WITHDRAWN as undefined**: it appeared in this gate and nowhere else —
no state invariant, no initialization, no debit sites, no terminal —
and an undefined fund-safety primitive in a gate is a box an
implementation can tick while `withdrawSalary` drains the very
collateral the gate exists to protect. Two defined options suffice; a
third may be added only as a fully specified mechanism.

**And the INTENT-row move must carry the FILL path with it, or it breaks
the very order it protects.** The old order names the Diamond as maker
and its parameters are hashed — moving the collateral to the holder while
changing only teardown leaves the LOP fill reverting for missing tokens,
or consuming unrelated same-token Diamond custody, and a later holder
debit delivers nothing to the taker. The move is valid because the
orders already route through the Diamond's own `preInteraction`
(extension bytes pin it, `SwapToRepayIntentFacet.sol:113`), and the
HANDLER behind that pinned target is Diamond-upgradable: for a commit
flagged holder-custodied, the upgraded handler **pulls the row's custody
from the holder into the Diamond just-in-time for the fill**
(delta-checked, debiting the INTENT row in the same act), so the hashed
order is untouched and the tokens are where the LOP transfer expects
them. Where a commit's order does NOT route through the handler, this
alternative is unavailable — cancel-and-recreate or count-zero are the
remaining options.

**(a2) Every fresh OUTFLOW takes its TOKENS from the holder, not only its
accounting from the ledger.** Charging `received − paid` while the tokens
leave the shared balance re-creates the payroll collision in reverse: the
remittance path today has `LibRewardRemitDispatch.dispatchRemitTail`
approve the messenger from the DIAMOND, so a 100-fresh remittance against
an underbacked payroll balance drains payroll's tokens while the reward
100 sits stranded in the holder. So: claims, remittances and the compensation dispatches MOVE fresh
custody out of the holder (delta-checked, in the same act as their ledger
charge) — but an **ABSORPTION (expiry, forfeiture) into `recycleBucket`
is an IN-HOLDER attribution transfer, fresh row → recycled row, moving no
tokens**: the recycled backing must live in the same protected contract,
so exporting it to the shared balance would unback the very credit the
absorption writes (only actual external payouts and transports move
tokens out) — and a
mixed fresh/recycled CCIP send combines its two custody sources
explicitly — the fresh share pulled from the holder into the outbound
set-aside at dispatch, the recycled share from the bucket's PROTECTED
custody — so neither side's tokens can substitute for the other's.

**The funding GATES move with the funding — every check that inspected
the Diamond balance reads the holder attribution once custody lives
there.** `RewardClaimFacet` and both sweep paths gate through
`LibVpfiRecycle.backingPosition`, whose balance term is
`balanceOf(address(this))`, and `_entryExecutableNow` derives its
funding check from the same position — so a fully funded state (100 in
the holder, no spare Diamond VPFI) would be REJECTED by the very gates
that run before the new holder-debiting transfer logic ever executes.
The gate replacement is part of the custody change, not a follow-up:
`backingPosition`'s balance term and `_entryExecutableNow`'s funding
read become the consumer's ELIGIBLE holder attribution (its era,
transport, and bucket rows as applicable), and no gate anywhere reads
the shared Diamond balance for reward funding again.

**And "the bucket's custody" means protected custody too — the recycled
side has the same enemy.** A `recycleBucket` counter over shared Diamond
balance is the payroll collision again: `withdrawSalary` consumes the
tokens without decrementing the bucket, and the next recycled claim or
remittance fails or substitutes unrelated custody while its ledger
reports funding. The protected custody contract therefore carries a
RECYCLED attribution row alongside the per-era fresh ones — one holder,
attributed rows per ledger — and recycled ingresses, classifications and
outflows move that attributed custody exactly as the fresh rules
prescribe for theirs.

**(b) The compensation dispatches are outflows too**, and naming only
`remitRewardBudget` missed them. `remitManualBudget` and
`remitSupplementalBudget` send fresh VPFI through `dispatchRemitTail` and
increment `rewardBudgetRemittedGlobal` on their non-recovery branch
(`RewardCompensationDispatchFacet.sol:303`, `:514`) without ever calling
`remitRewardBudget`. Implemented from the old table, those tokens would leave
Base with the canonical bound untouched — the same funding still available to a
local claimant. **The `…FromRecovery` variants are deliberately excluded**: their
original outflow was already charged, so charging the redispatch would
double-count.

**(c) Recording a debit does not BOUND a send — the same error as the claim
path, one section later.** The dispatches check the 69M schedule and not
`received − paid`, so with 10 fresh delivered, 20 requested, and 10 more in the
Diamond for payroll, the transport sends all 20 and leaves `paid > received`
afterwards. **Every non-recovery fresh transport rejects against remaining
canonical delivered headroom before approving or transferring**, then charges
the same amount atomically. Bound first, charge second, both at the same point.

**The two bootstraps are ONE operation, not two independent ones.** An earlier
revision seeded `received = H` (the reconciled reward custody) while the paid
rebase separately installed `paid = P` (historical paid value) — leaving the
bound at `H − P` rather than the intended opening headroom `H`, and **rejecting
every funded claim whenever `P ≥ H`**, which on a long-lived deployment is the
normal case rather than an edge one.

⚠️ **On an EXISTING canonical deployment there is no ledger that can prove any
`H` at all, and an administrator importing a figure is the enumeration problem
by another name.** §5b establishes that "balance minus every other owner" is
unknown and unclosable — so an over-estimated `H` publishes claim headroom
backed by exactly the borrower, payroll and treasury custody this bound exists
to protect, with no check able to catch it.

**So the legacy canonical bootstrap opens at ZERO HEADROOM and funds forward —
and "zero headroom" means `received = paid`, NOT `received = 0`.** An earlier
revision said the latter, which is a different and much worse thing: with the
paid rebase installing a historical `paid = P`, starting `received` at zero
means every subsequent `fundRewardPool(F)` is swallowed until cumulative funding
exceeds `P`. On a long-lived deployment that can absorb a large amount of
**provably new** funding and block claims indefinitely — punishing the operator
for the deployment's history rather than bounding it.

Seeded at `received = paid`, the bound opens at exactly zero and each
delta-checked transfer raises usable headroom one-for-one, which is what the
`received = H + paid` formula already implied for the provable case.

**And `bootstrapRewardPool` is REMOVED for this deployment class, not merely
deprecated.** Leaving it alongside the zero-and-fund-forward rule gives an
implementer two contradictory bootstrap contracts, and the one that takes an
administrator-supplied `H` is precisely the unverifiable path this correction
exists to eliminate. It survives only where a **provable provenance ledger**
exists — and a deployment with one is not the deployment being discussed here.

The definition below therefore applies **only** where a provable provenance
ledger exists:

**`H` is FREELY SPENDABLE fresh reward custody, not "reward-owned VPFI".** An
earlier revision said the latter, which double-counts the recovery position: if
`H` includes fresh VPFI sitting in the Base recovery position, its original
dispatch is already in `paid`, and the `…FromRecovery` redispatches are
deliberately exempt from future debits. Concretely — 100 dispatched and returned
gives `paid = 100` and recovery custody `100`; the bootstrap then publishes 100
of local headroom, an uncharged recovery redispatch sends the same 100 away, and
the headroom remains to consume unrelated Diamond custody.

So `H` excludes `rewardBudgetRecovered − rewardBudgetRedispatched` and every
other restricted reward position — the test is **"can a local claim spend
this?"**, not "does this belong to rewards?".

**And the exclusion is only the ACCOUNTING half — the recovered TOKENS
must live in the protected holder too, in a dedicated RECOVERY row.**
The current receiver forwards a stranded return's VPFI into the shared
Diamond balance; excluding the position from headroom stops local
claims from spending it, but payroll or any other foreign Diamond
outflow still can — after which the intact recovery counters describe
tokens that are gone, and a redispatch reverts or substitutes unrelated
custody (slice 0's failure, through the recovery door). So every
recovery ingress credits the holder's RECOVERY row (the tokens enter
the holder, not the shared balance), and the uncharged
`…FromRecovery` redispatch debits that row — never the shared balance,
never the live-fresh allocation.

So the canonical bootstrap sets **`received = H + paid`** after the paid rebase
has installed `P` — or, equivalently, resets the paid baseline to zero and sets
`received = H`. The first is preferable because it preserves the paid counter's
continuity for anything else reading it; either way **the pair is applied
together, in a fixed order, under the same pause**, and neither is meaningful
alone.

**Migration for an existing canonical deployment needs a DIFFERENT call, and an
earlier revision reused `fundRewardPool` for it — which cannot work twice over.**
`fundRewardPool` transfers `amount` in and requires an exact positive balance
delta, so pointing it at VPFI the Diamond already holds either imports a second
`amount` from the admin or fails the delta check. And "balance minus every other
owner" is precisely the inventory §5b establishes is **unknown and unclosable** —
using it here would reintroduce the enumeration this whole section replaced,
and would classify unrelated custody as claimable.

~~**`bootstrapRewardPool(H)`**~~ — ⚠️ **NOT CUT INTO THE DIAMOND for a
deployment without a provable provenance ledger.** An earlier revision described
it here as the migration path and then, three sections later, said it was
"removed for this deployment class" — leaving the normative contract standing.
The contract cannot enforce an off-chain distinction, so a selector that exists
can be called: an administrator overstating `H` still exposes unrelated Diamond
custody as canonical claim headroom, which is the whole failure. **The selector
is omitted from that deployment's upgrade**, not merely discouraged; the
zero-headroom seed plus delta-checked `fundRewardPool` is the only path.

The description below is retained for the deployments that DO have a provenance
ledger, where the call is cut: a separate, ADMIN-only, one-shot, pause-gated
import whose argument is exactly the `H` defined above: **freely spendable
fresh reward custody, with `rewardBudgetRecovered − rewardBudgetRedispatched`
and every other restricted position excluded.** An earlier revision described
the argument as an "independently reconciled reward-owned figure", which is the
ownership test this section has already rejected — an implementer following the
call contract would reproduce the recovery-position double-spend exactly (the same off-chain reconciliation the mirror bootstrap
performs), **RELOCATES the proven custody into the dedicated holder in
the same act — or verifies the holder already carries exactly that
attributed amount — and** is **irrevocably finalized before unpause**
("moves no tokens" was the pre-holder wording, and it published
spendable headroom while the proven backing sat payroll-exposed in the
shared balance — or unusable against an empty holder — per the
provenance-relocation rule above). The
finality is the load-bearing part on both sides: any increment to `received`
publishes fresh payout headroom with no transfer behind it, so a writer left
callable after reconciliation defeats the delivered bound entirely. Same shape as
the existing one-shot `seedArmedFreshPaid` on the paid side, and for the same
reason.

> **Superseded (#2910).** Neither paid-side importer exists any more: the
> P1-b `seedArmedFreshPaid`, the `rebaseArmedFreshPaid` this section designs
> and their two one-shot guards were retired, with the bootstrap writers' and
> the activation's rebase prerequisite and the in-place refresh's bootstrap
> mode. A paid history to import exists only on a Diamond upgraded in place,
> and every chain is a fresh deploy (owner decision O1 = A), whose paid and
> received sides both start at zero, so `received == paid` holds at deploy and
> the activation still verifies it on the canonical chain. The reasoning below
> is kept as the record of why the importer had the shape it had.

**The paid side needs a NEW importer; `seedArmedFreshPaid` cannot serve.** An
earlier revision routed the broadened paid history through it, and it is
unusable for two independent reasons: it is one-shot, guarded by
`armedFreshPaidSeeded` (`RewardReporterFacet.sol:1266`), and on a live mirror it
**may already have been consumed by the P1-b migration** — such a deployment
simply cannot call it again for the newly included legacy payouts and
absorptions. Even unused, its `+= amount` semantics take a delta while this
section describes reconciling a *total*, which the earlier text never
disambiguated: importing the total on top of an existing counter double-counts,
importing a delta against an unseeded counter under-seeds.

So: **a new paused, one-shot `rebaseArmedFreshPaid(total)`** that sets `paid` to
`max(existing, total)` — **never below what it already holds** — rather than
adding to it, **and atomically sets `received` to that same resulting figure on
the canonical chain**, installing the zero-headroom baseline in the same call.

That second clause is not tidiness. With `bootstrapRewardPool` removed and
`fundRewardPool` unable to initialize anything (it requires a positive token
delta), this is the **only** migration call a no-provenance canonical deployment
has — so without it such a deployment ends at `paid = P, received = 0`, which is
negative headroom, and every subsequent transfer is swallowed until funding
exceeds `P`. The `received = paid` rule was stated three sections away and had
no call to implement it. An earlier revision of this contract said "SETS",
with the non-reduction floor stated only three sections later; an implementer
following the call contract would lower `paid` whenever the off-chain
reconstruction omitted a prior administrative retirement watermark, which is
exactly the case the floor exists for, and republish already-retired delivered
headroom, with its own guard flag
so it is independent of whether the P1-b seeder ran — **and which also consumes
or disables the old seeder's guard.**

That last clause is not tidiness. If P1-b never ran, `armedFreshPaidSeeded` is
still false, so after the absolute total is installed the old additive
`seedArmedFreshPaid` remains callable and a stale migration call would `+=`
historical paid value on top of it. That double-counts, **permanently removes
valid delivered headroom, and arrives after the one-shot rebase can no longer
correct it** — a one-way loss from a leftover selector. Either the rebase sets
the old guard, or the old selector rejects once a rebase has occurred; the first
is fewer moving parts. Setting rather than adding
is what makes it correct regardless of the deployment's history — the
reconciliation already produces an absolute figure, and asking it to produce a
delta reintroduces exactly the ambiguity above.

**The mirror's received-side migration writer takes the identical contract** —
ADMIN-only and paused per entry, a **multi-entry EPOCH**, NOT a one-shot call
finalized before unpause. **And for the pre-d2 LEGACY lane it is closed by
nothing**: §5c establishes that no observable transport terminal exists there,
so finalization is available only where an actual observed terminal does exist.
An earlier revision of this contract said "closed by a single explicit
finalization" without that qualification, which lets an implementer finalize
after bootstrap and leave a later-executed legacy packet permanently
unreconcilable. An earlier
revision of this line said one-shot; §5c establishes why that cannot work — the
bootstrap consumes it before claims resume, so the first delayed legacy packet is
stranded. Every "one-shot" and "time-bounded" description of this writer is
superseded by the epoch-and-finalization contract. An earlier revision said
only that such a writer "is needed", which left its authorization and its
shutdown unspecified; those are the two properties that decide whether it is a
migration tool or a permanent hole.

**5. Closures 2 and 3**, independent of the above and blocking arming just as
hard. Closure 3 additionally requires the fourteen-row role matrix in §5c — the
matrix itself, not a note that one is needed.

**The chokepoint becomes fund-safety-critical the moment slice 1 lands.**
`vaultWithdrawERC20` / `freeBalance` today protect a user from over-drawing
their own vault; afterwards they also protect rewards from consuming user
money. Every bypass becomes a fund-safety hole. That reclassification should
land in the same PR as slice 1, not after it.

## 5c. Closures 2 and 3 — ROOT fixes exist for both (scouted 2026-08-31)

The owner asked whether these can be fixed at the root instead of patched
per path. Scouted against the tree: **yes for both, and in both cases the
per-path patch is the worse answer — for closure 2 it is not merely worse but
INCOHERENT.**

### Closure 3 — the detached role. One negation, fourteen readers.

```solidity
function isMirrorRewardChain(Storage storage s) internal view returns (bool) {
    return !s.isCanonicalRewardChain && s.baseChainId != 0;
}
```

That negation is read at **14 sites across 6 files**
(`InteractionRewardsFacet` ×2, `RewardCommitmentFacet` ×2,
`RewardHorizonSweepFacet` ×2, `RewardRemittanceFacet` ×1,
`RewardReporterFacet` ×3, `LibInteractionRewards` ×4). Each site
independently decides two things from it: *am I bounded* and *do I record*.

That is why the detached state fails in two directions at once rather than
one. `deliveredFreshBound` returns `type(uint256).max`, and every paid-side
writer stops recording — not through separate bugs but through the same
expression, read fourteen times, with no case for the third state.

**Root fix: replace the boolean with one exhaustive role resolver** —
`{Canonical, Mirror, Unconfigured, Detached}` — and give the non-canonical,
no-base states a DEFINED behaviour instead of letting them inherit "not a
mirror ⇒ unbounded". Every site then reads one function, and the extra states
stop being an accident of negation. Fourteen call sites collapse to fourteen
reads of the same decision.

*(This paragraph said `{Canonical, Mirror, Detached}` until the correction
below. Three states are not enough: the third predicate covers both a detached
chain and a never-configured one, which need opposite answers — and two live
deployments sit in it today.)*

Fail-closed is the right default for `Detached`: bound `0` (nothing new is
claimable) rather than `max`. A detached deployment has no authenticated
source of further delivery, so anything else is a promise the chain cannot
keep. The role change already has an administrative retirement
(`paid = received`) for the residual, so the operator path exists.

**This is a root fix, but "no per-path change" overstates it, and an earlier
revision said exactly that.** The resolver removes the *accidental* third state;
it does not decide what each reader should do with it, because the fourteen
sites are not all asking the same question.

Two kinds of reader, and one boolean cannot serve both:

- **Accounting readers**, e.g. `deliveredFreshBound`. Fail-closed here means
  bound `0`. If `Detached` collapses to "not a mirror", the site treats it as
  canonical and the bound goes to `max` — fail-OPEN, the exact defect.
- **Authorization gates**, e.g. `RewardCommitmentFacet._assertMirror`
  (`:264-270`) and `RewardRemittanceFacet.sendRemitAck` (`:1528-1533`), which
  revert unless `isMirrorRewardChain`. Fail-closed here means "not a mirror" —
  deny. If `Detached` collapses the other way to satisfy the bound, these gates
  start *permitting* mirror-only cross-chain operations on a chain with
  `baseChainId == 0`.

The two fail-closed directions are opposite, so no single boolean value for
`Detached` is correct everywhere. What the resolver buys is that the third state
becomes **nameable and total** rather than an artifact of negation; each reader
then declares the roles it accepts. That is still a root fix — the source of the
ambiguity is removed once, not fourteen times — but it lands as fourteen small
explicit role selections, not zero edits.

**And "each reader declares its own roles" is not yet an implementable
invariant.** The two examples above are the easy ones. The fourteen readers also
choose pool pricing, allowance construction, compensation handling, reporting
and paid-ledger mutation, and for those a locally plausible choice can still
hand `Detached` canonical schedule funding, or permit a state change that a
bound of zero cannot then fund — a reader can be individually defensible and
jointly wrong.

So **closure 3 is not closed until the design carries an explicit role/behaviour
matrix for all fourteen sites.** An earlier revision said writing it was "the
remaining work" — which is a plan for a matrix, not a matrix, and leaves the
implementer exactly where they were. Here it is.

##### ⚠️ Correction — the role is FOUR states, and `Detached` cannot be inferred

Every revision of this section up to now defined **`Detached` as
`baseChainId == 0` on a non-canonical chain**. That predicate is not the
detached role. It is the detached role **unioned with a deployment that was
never configured at all**, and the two want opposite behaviour:

- A chain that was a mirror and lost its base **has** spent delivery backing it
  cannot re-earn, so it must fail closed.
- A chain that never joined the mesh has **no delivery, no residual and no
  counterparty** — it is a single-chain deploy, and the codebase deliberately
  gives it canonical semantics today. `RewardReporterFacet.setBaseChainId`'s
  own natspec (`:1240-1247`) says so in terms: a non-canonical deployment that
  leaves this at zero "receives canonical / single-chain semantics… Zero here
  is a real configuration state with consequences, not an absence."

**This is not hypothetical, and it is not a future risk — it is the live state
of the deployed mesh.** Reading `getRewardReporterConfig()` on every chain in
`contracts/deployments/` on 2026-09-07:

| Chain | `baseChainId` | `isCanonical` | Role under the OLD definition |
| --- | --- | --- | --- |
| base-sepolia | 84532 | true | Canonical |
| sepolia | (pre-T-068 facet — see below) | false | Mirror |
| **arb-sepolia** | **0** | **false** | **`Detached`** |
| **bnb-testnet** | **0** | **false** | **`Detached`** |
| op-sepolia | (pre-T-068 facet — see below) | false | — |

So shipping the matrix's `Detached` column as specified would move
**arb-sepolia and bnb-testnet from working single-chain semantics to bound `0`
— freezing every reward consumer on both.** That is precisely the failure the
⚠️ note below reserves for the *canonical* column, arriving instead through the
column this design nominates as the safe independently-deployable piece. The
`Detached`-only scoping does **not** de-risk the change; it relocates the
freeze.

*(Method note: the probe cross-checks each returned `localChainId` against the
endpoint's live `eth_chainId`. op-sepolia and sepolia FAIL that check —
sepolia returns the LayerZero endpoint-id pair 40161/40245, so those Diamonds
still carry a pre-T-068 `RewardReporterFacet` whose return shape differs from
source. Their role is therefore **unknown**, not "as tabulated", and the two
that matter above are the two whose shape does match. A decode that had been
trusted without the cross-check would have reported four detached chains with
equal confidence.)*

**Root cause: the role is INFERRED from two fields whose zero values are
overloaded**, and the resolver as specified keeps inferring it from the same
overloaded pair — so it makes the third state nameable while inheriting the
exact ambiguity that produced the defect. Naming a state does not disambiguate
it.

**Fix: record the role transition instead of inferring it.** Rows 8–10 already
establish that the two setters are the *only* sites that mutate the role, so
the missing bit is observable exactly where it is created. Add one storage
flag — `rewardRoleConfigured`, set by **both** setters on every call — and the
resolver becomes total over four states:

| Predicate | Role | Behaviour |
| --- | --- | --- |
| `isCanonicalRewardChain` | **Canonical** | canonical column |
| `!canonical && baseChainId != 0` | **Mirror** | mirror column |
| `!canonical && baseChainId == 0 && !rewardRoleConfigured` | **Unconfigured** | **canonical / single-chain semantics — today's behaviour, unchanged** |
| `!canonical && baseChainId == 0 && rewardRoleConfigured` | **Detached** | the fail-closed column below |

⚠️ **It DOES need a role BACKFILL on in-place upgrade, and an earlier
revision of this paragraph said it did not** (Codex #2070 r6 P1). A Diamond
that was configured and then detached BEFORE this field existed carries
`rewardRoleConfigured == false` after the upgrade, and the resolver reads it as
`Unconfigured` — `max` bound, fail-open — when it must be `Detached`. State
cannot close this: a demoted canonical chain and a never-configured one are
byte-identical (`!canonical`, `baseChainId == 0`, and — base-sepolia proves it
— even `rewardMessenger == 0` on a chain that WAS configured). So the record
is backfilled by an explicit **migration step in the in-place refresh**: for
every chain, re-assert its role through the setters from the operator's
recorded topology (`ConfigureRewardReporter` is idempotent and stamps the
flag; a known-detached chain gets `setBaseChainId(0)`), then read
`getRewardRole()` back and compare it to the expectation — the refresh
procedure carries that readback. A chain the operator declares
never-configured needs no call and resolves `Unconfigured`, which is correct
for it.

**Apart from that step, this needs no storage migration, and that is a property of the design rather
than luck.** The flag defaults to `false`, which is correct for every chain now
deployed: the canonical and mirror arms dominate for base-sepolia and sepolia,
and arb-sepolia / bnb-testnet resolve to `Unconfigured` — keeping the semantics
they run on today. And because *the only path into `Detached` is through a
setter, and every setter stamps the flag*, no chain can reach the fail-closed
role without the bit being written. The resolver is total by construction, not
by migration.

Rejected alternative — **infer "was configured" from
`rewardBudgetArmedFreshReceived != 0`.** A mirror that received nothing before
detaching reads as `Unconfigured` and fails open. Inference over overloaded
state is the disease, not the cure.

Rejected alternative — **store a `RewardRole` enum outright.** It duplicates
`baseChainId`, which is read directly at ~20 further sites (`TreasuryFacet`,
`MirrorTierReceiverFacet`, `RepatriationFacet`, `RewardCommitmentFacet`,
`RewardRemittanceFacet`, `RewardAggregatorFacet`), so the enum and the chain id
can disagree and every one of those sites is then reading a stale role. The
flag adds exactly the one bit genuinely missing and keeps a single source for
the chain id.

**Consequence for the table below: it has a fourth column.** `Unconfigured`
takes the **Canonical** column's answer at every row *as that column reads
today* (`max` bound, no paid-delta recording) — deliberately, because a
single-chain deploy has no delivered ledger to bind to, and slice 4 is what
gives the canonical column its real answers. When slice 4 lands, `Unconfigured`
stays with the pre-slice-4 canonical behaviour rather than following it; a
single-chain deploy has no `received` writer either.

---

The fourteen readers of `LibVaipakam.isMirrorRewardChain`, with what each is
actually asking and the answer for each role. **`Detached` means a chain that
was configured into a reward role and no longer has one** (`baseChainId == 0`,
non-canonical, **and** `rewardRoleConfigured`): no authenticated source of
further delivery and nobody to report to. A never-configured deployment is
`Unconfigured`, not `Detached` — see the correction above.

**The `Unconfigured` column is today's canonical / single-chain behaviour, FROZEN.** It is explicit per row (Codex #2070 r5 P2) because a matrix that describes a column it does not show is exactly the kind of gap that gets implemented as "same as Canonical" — and when slice 4 moves Canonical from `max` to the delivered bound, an Unconfigured chain has no `received` writer to fund that bound, so "same as Canonical" freezes every single-chain deploy. Where a cell says *today's behaviour*, it means the pre-slice-4 canonical behaviour, permanently.

| # | Site | Real question | Canonical | Mirror | **Detached** | **Unconfigured** |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `InteractionRewardsFacet.sweepForfeitedInteractionRewards:101` | which bound applies to the forfeit sweep | **matching transport → eligible ERA balance → delivered bound** (was `max`; the era term is §5c's own order — an era balance is invisible to the live bound, so transport-then-live gave a retired-era obligation zero allowance) | matching transport → eligible era balance → delivered bound | **matching transport-epoch balance FIRST, then the eligible ERA balance** (live headroom 0) — transport-first is ROLE-COMMON, per the lifecycle's debit order and row 13 | **`max`** — no delivered ledger exists to bound against; today's canonical behaviour, and it does **NOT** follow the Canonical column's slice-4 change |
| 2 | `…:128` | does the sweep record a paid delta | **only the fell-through-to-live portion** (was "no", then an unqualified "yes" — a sweep funded by transport or a retired-era balance must not also suppress future live headroom) | same — fell-through only | **only the portion that FELL THROUGH to live funding** — an era-funded outflow debits its era balance and nothing else | **no** — nothing is delivered-funded, so there is no paid delta to record |
| 3 | `RewardCommitmentFacet.isDayCommitmentReady:191` | is a day's commitment reportable | n/a | yes | **no** — nobody to report to | **n/a** — not a reporter; nobody to report to and no base to report to |
| 4 | `RewardCommitmentFacet._assertMirror:268` | AUTH: may this chain report | revert | allow | **revert** — fail closed | **revert** — not a mirror (fail closed, same as Detached) |
| 5 | `RewardHorizonSweepFacet.sweepExpiredInteractionRewards:162` | which bound applies to expiry | **matching transport → eligible ERA balance → delivered bound** (was `max`) | matching transport → eligible era balance → delivered bound | **matching transport-epoch balance FIRST, then the eligible ERA balance** (live headroom 0) | **`max`** — as row 1; frozen at today's behaviour |
| 6 | `…:237` | paid-delta recording on expiry | **only the fell-through-to-live portion** (was "no", then an unqualified "yes") | same — fell-through only | **only the fell-through portion** — same rule as row 2 | **no** — as row 2 |
| 7 | `RewardRemittanceFacet.sendRemitAck:1529` | AUTH: may this chain ack a remittance | revert | allow | **revert** — fail closed | **revert** — not a mirror |
| 8 | `RewardReporterFacet.setBaseChainId:1254` | is this a role transition needing residual retirement | n/a | yes | **yes — this is the site that CREATES and CLEARS Detached** | **n/a as a transition source; the WRITE is what ends this role** — a non-zero base makes it Mirror, and an explicit zero stamps it Detached (a configuration act, deliberately) |
| 9 | `RewardReporterFacet._retireDeliveredResidualOnRoleChange:1286` | retire the delivered residual | n/a | on transition | **on ENTERING Detached, retire the counter AND relocate its backing; on LEAVING, start from zero** — see below | **n/a** — no delivered ledger, so nothing to retire on the way out; the stamp on leaving is what matters |
| 10 | `RewardReporterFacet.setIsCanonicalRewardChain:1301` | same, canonical side | yes | n/a | **yes** | **n/a as a source; `true` makes it Canonical** — and stamps `rewardRoleConfigured`, so demoting later lands in Detached, never back here |
| 11 | `LibInteractionRewards._walkSideDays:1823` | pool pricing / schedule funding | canonical schedule | mirror-delivered | **0 — must NOT fall through to canonical schedule** | **canonical schedule** — a single-chain deploy funds its own armed days from the cap, exactly as today |
| 12 | `LibInteractionRewards.sweepExpiredEntry:3245` | expiry accounting source | canonical | mirror | **mirror-shaped, bound 0** | **canonical** — as today |
| 13 | `LibInteractionRewards._entryExecutableNow:3776` | may this entry execute now | **if funded, measured VINTAGE-BLIND** (was "always") | **same — see note** | **if the PREPARED transport coverage plus the eligible ERA BALANCE covers it** (live headroom stays 0). The predicate is a VIEW and cannot run the bounded batch scan — coverage spread across more small batches than one scan permits would read false forever, the sweep never reaching the allocator it needs to become true. So discovery is a separate, permissionless, stateful **PREPARATION operation**: it runs the paginated scan-and-stage machinery for an obligation ahead of time, accumulating staged coverage across calls, and the predicate reads the O(1) result — staged total plus cursor-visible balance, **applied through the same per-day TWO-LEG allocation as settlement BEFORE any drought check runs**: the recycled drought test compares recycled need against the bucket first today, so a transport-backed recycled claim (the 5-fresh/5-recycled example) would read non-executable against an empty bucket even with full prepared coverage — the drought computes on the recycled residual NET of prepared transport, the fresh check likewise on its net leg. Prepare until covered, then the clock and the sweep see it — both legs.<br>**The prepared-coverage term is ROLE-COMMON, not Detached-only**: legacy packets route into the transport epoch after reattachment and after permanent promotion too, and their targeted obligations must consume it before era/live funding under every role — a retired claim backed solely by a late batch must read executable on Canonical and Mirror exactly as on Detached, or its era never terminalizes | **always** (schedule-funded, no bound) — today's behaviour; the Canonical column's vintage-blind measurement is slice-4 scope and does not apply here |
| 14 | `LibInteractionRewards.deliveredFreshBound:4211` | THE bound | **delivered** (was `max`) | delivered | **0** | **`max`** — and this is the cell the whole column exists for: when slice 4 moves Canonical to the delivered bound, Unconfigured **stays at `max`**, or every single-chain deploy freezes |

**Two rows carry the whole risk and are worth reading twice.** Row 11 is where
treating `Detached` as "not a mirror" silently funds payouts from a canonical
schedule that has no tokens behind it — the fail-OPEN direction. Rows 4 and 7
are where treating it as "a mirror" enables mirror-only cross-chain operations
on a chain with `baseChainId == 0`. Those are opposite errors from the same
missing third state, which is why no single boolean value works and why this
matrix — not the resolver — is the substance of closure 3.

**An ERA-FUNDED outflow debits its era balance ONLY — it must not increment the
live `paid` counter**, and rows 2 and 6 said it should. The consequence is a
double charge against future funding: a transition from `received = 100,
paid = 90` carries 10 into the era and sets live headroom to zero; sweeping that
10 while also recording a live paid delta means the next 20-token delivery
exposes only 10 of headroom, though the era funds — not the live ledger — paid
the sweep. The claim chokepoint takes the same qualification: **charge live
`paid` only with the portion that fell through to live funding.**

**Rows 1, 5 and 13's `Detached` answers all carry the ERA BALANCE, and an
earlier revision set them to a flat zero.** A retired-era obligation that
becomes forfeitable or expires while the chain is `Detached` must be able to
consume the funding already carried for that era — otherwise the reward-specific
absorption is refused, the era's obligations never terminate, and the
all-obligations-terminal transition that disposes of the residual **can never
fire.** A flat zero there does not merely block a sweep; it makes the era
immortal.

**Row 13 also needs its MEASUREMENT changed, not just its role answer.** The
predicate today takes only `armedFresh` from `_userArmedFreshNeedWithLegs`
(`LibInteractionRewards.sol:3771-3775`) and compares that against the bound. Once
the ledger is vintage-blind and `_deliverReward` rejects on the **total** fresh
component, a claimant whose need is entirely pre-`D*` has `armedFresh == 0` and
therefore passes a predicate their claim cannot satisfy: their expiry clock keeps
running while exhausted delivered headroom makes the claim impossible, and the
entry can expire the moment funding arrives. Switching the row from "always" to
"if funded" without widening the measurement leaves that gap on both roles, which
is why the Mirror cell is not unchanged either.

So the predicate compares the claimant's **aggregate vintage-blind fresh need
— capped at `poolRemaining()` first — against the delivered bound**: the claim
path itself truncates total fresh spend to the pool cap before checking backing
(`RewardClaimFacet` scales against `poolRemaining()`), so near pool exhaustion
a claimant with 10 of legacy entitlement, 1 of pool headroom, and 1 delivered
unit is PAYABLE at 1 — and an uncapped comparison of 10-versus-1 reads the
entry non-executable, its expiry never accrues, and its retired era can never
reach the all-obligations terminal over a claim that would succeed. The capped
aggregate is the same quantity `_deliverReward` actually spends (the
`_userClaimFundingNeedViewWith` ordering, preserved). Anything narrower — or
uncapped — makes the two disagree, and the expiry clock is the one that runs
silently.

**Every canonical cell marked "(was …)" changes WITH slice 4, not only row 14.**
An earlier revision of this matrix updated the bound and left the canonical
forfeit/expiry allowances at `max`, their paid-delta cells at "no", and
`_entryExecutableNow` at "always" — which would let a canonical sweep absorb
fresh value **without consuming its funding allowance**, and let a canonical
expiry clock run while delivered funding is zero. Fixing the bound alone does not
repair the readers that bypass it.

So slice 4 lands **all** of these together, or Base has a delivered bound with
four documented ways around it.

**Retiring the counter must relocate the BACKING, not just the number.** A
mirror entering `Detached` with `received = 100`, `paid = 0` has 100 delivered
VPFI sitting in the Diamond. Setting `paid = received` removes all 100 of claim
headroom and moves nothing — and the zero baseline on reattachment then leaves
existing claims waiting for a **second** delivery while the first 100 is
untracked and unusable. The retirement was introduced to stop an old residual
being reusable; done to the counter alone it strands the tokens instead.

**This applies to EVERY effective role change, not only entry into `Detached`.**
`setIsCanonicalRewardChain` permits direct Mirror→Canonical and
Canonical→Mirror transitions and calls the same retirement helper
(`RewardReporterFacet.sol:1296-1339`), so a rule scoped to `Detached` leaves
those paths retiring the live counter without re-keying its backing — the
stranded-custody defect again — or retaining a prior-era residual for reuse,
which is the defect the retirement exists to prevent. Same counter, custody and
era transition on all of them.

**Chosen: an ERA-BOUND CARRY-FORWARD.** An earlier revision offered this or a
repatriation position as equivalents; they are not. Repatriating the backing
leaves the mirror's already-accrued claims waiting on a fresh delivery — the
liveness failure described immediately above — so it trades a stranding for a
freeze.

The carry-forward, specified so neither the funds nor their obligations can be
retired by accident:

- **Counter.** On **every effective role change** — entering `Detached`, and
  the direct Mirror→Canonical and Canonical→Mirror transitions
  `setIsCanonicalRewardChain` permits — the residual **`max(received − paid, 0)`** moves to
  an **era-scoped** balance keyed by the retiring era — **and a NEGATIVE
  residual is carried as an opening DEFICIT on the new baseline, never
  forgiven.** The saturation protects the role change from reverting; it must
  not also zero the debt: with `received = 100, paid = 100` and a 20-unit
  demotion (`80/100`), a reset-to-zero makes the next 20-unit delivery fully
  spendable — **cumulative fresh payouts of 120 against 100 authenticated
  receipts.** So the new era opens with `paid − received` pre-charged against
  it (equivalently: the deficit must be resolved before the role change is
  permitted). Saturate the era balance; carry the deficit. The saturation is not
  defensive padding: a demoted or unwound confirmation can legitimately leave
  `paid > received` after some of the credited value was already paid, which is
  exactly why the live bound floors at zero
  (`LibInteractionRewards.sol:4199-4214`). A bare subtraction would either revert
  the administrative role change under checked arithmetic or, unchecked, mint an
  enormous era balance out of an underflow — **a valid unwind wedging role
  reconfiguration, or funding an era from nothing.** An earlier revision of
  this bullet said "on entering `Detached`", which left the direct transitions
  with no counter rule even after the paragraph above extended the scope: the
  contract an implementer follows is this list. The live counters go to the
  required zero baseline; the residual is not deleted, it is re-keyed.
- **Custody.** The delivered VPFI does not move — **and "does not move"
  now means it stays in the DEDICATED HOLDER**, re-attributed to the
  era's balance rather than the live one. An earlier revision said "stays
  in the Diamond", which the custody rule has since made exactly wrong:
  holder-funded backing left in the shared balance at a transition is
  re-exposed to the payroll drain the holder exists to prevent, and an
  era ledger pointing at the Diamond points away from its actual tokens.
  A HISTORICAL Diamond-side amount (pre-holder inventory) backs an era
  only after passing the same provenance-or-replacement rule as every
  other ambient claim of backing — labeling is not proving, here either.
- **Claims.** Claims accrued under the retired era consume the era-scoped
  balance **first**, and any excess then debits the **live** delivered headroom
  like any other claim. **The era balance is threaded through the ENFORCEMENT
  and EXECUTABILITY checks too, not just the settlement arithmetic** — otherwise
  a claim fully backed by its era balance is rejected by `_deliverReward`
  against a zero live bound, and matrix row 13 simultaneously reports it
  unexecutable, so **an abandoned retired claim can never even become
  terminal.** Both checks take `eraBalance + liveHeadroom` as the available
  figure and consume in that order — **PER ERA, never in aggregate.**

  A single `claimInteractionRewards` window or expiry batch can span days from a
  retired era and the current one, and the design otherwise passes one aggregate
  fresh component to `_deliverReward`. A call carrying 10 of old-era need and 90
  of live-era need would then consume **100** from the old era — current claims
  spending funding reserved for the old era's other obligations, leaving those
  dependent on a future delivery that may never arrive.

  So the fresh component is decomposed **per era** and threaded that way through
  claims, absorptions, enforcement and executability, with **each era's debit
  capped by the need accrued in that era.** An era balance is a fund for its own
  obligations, and an aggregate figure cannot express that. Making the era balance their ONLY source would freeze
  the excess permanently: with `received = 100`, `paid = 90` and 50 of
  outstanding retired-era claims, only 10 carries forward, and the other 40 would
  wait forever while later deliveries land in a balance they may not touch.

  Falling through is also what keeps this consistent with the vintage-blind
  funding rule above — a claim is funded by delivered reward value, not by the
  era it happened to accrue in. The era balance is a **priority**, not a
  restriction: it exists so the residual is spent before new funding, never so a
  claim can starve beside money that would otherwise pay it.
- **`deliveredFreshBound`.** The era-scoped balance is **invisible** to the live
  bound. This is the property the retirement existed for: a residual cannot be
  spent twice by reattaching, because the new era never sees it.
- **Reattachment.** The new era starts at zero, per row 9. The old era's balance
  continues to drain against its own claims.
- **Terminal disposition.** An era balance is **not** necessarily exhausted when
  its claims are — mirror remittances may deliberately overfund eventually-capped
  claims, so a transition carrying 100 against 20 of remaining retired-era
  liability leaves 80 behind. Since that balance is invisible to the live bound
  and only retired-era claims may consume it, the surplus would sit in the
  Diamond forever: stranded by the mechanism built to stop stranding.

  So the era needs a **provable all-obligations-terminal transition** — every
  retired-era claim and sweep **settled, or expired AND its absorption booked**,
  **and every old-wire packet attributed to the era CLASSIFICATION-FINAL.** The
  legacy reconciliation epoch stays open indefinitely, so a packet's
  fresh/recycled split can be corrected after its era retires — and if the era
  has already terminalized and released its surplus, the correction has no
  source to debit: the attribution left with the transfer, and debiting live
  `received` consumes unrelated current-era funding. So a packet's
  classification is **finalized per packet** (its reclassification right
  explicitly closed) before its era's balance may release — or the terminal
  transfer carries the packet attributions forward so a later correction debits
  the moved balance rather than the live one. Finality-first is simpler and
  keeps the terminal proof self-contained.

  **And "every packet finalized" must be ENUMERABLE, or the terminal cannot
  check it.** Classification state is keyed by packet hash, so without a
  registry the terminalizer inspects an unknowable subset. Each era therefore
  maintains a **per-era OPEN-CLASSIFICATION COUNT** — incremented when the
  authenticated wire ingress LANDS the packet, decremented when its
  classification AND reclassification rights are closed — and the terminal requires it at zero,
  exactly parallel to the liability counter (which covers claims and sweeps and
  says nothing about packets). Two counters, two obligation classes, one
  terminal condition.

  **Increment at INGRESS, not at first classification — an earlier revision
  counted the operator's act instead of the arrival.** Classification can lag
  arbitrarily behind the wire: a packet landing in `uncounted` shortly before
  its era retires had, under first-classification counting, a zero open
  count — the era terminalizes and releases its balance, and the later
  classification must then credit a finalized era or draw unrelated live
  funding. Arrival is the authenticated, unfakeable event (the same
  delta-checked ingress that wrote `uncounted`), so arrival is what opens the
  obligation — and the backfill below therefore includes **already-arrived,
  not-yet-classified packets**, which the first-classification rule would
  have silently excluded from the initialization scan.

  **And the ingress stamps the packet's ERA, which its eventual
  classification CREDITS — the counter alone preserves finality but not
  destination.** A packet arriving in era A, classified after the role
  changed, would otherwise credit its fresh share to the LIVE `received`
  counter — era B's — so B's claims consume backing that era A's targeted
  obligations were counted open FOR: the open-classification count
  correctly blocks A's terminalization and then watches the money go out
  the wrong door. The packet record therefore persists its ingress era,
  and classification writes to THAT era's balance — live `received` only
  while the era is still current; the retired era's carried balance (the
  same retired-era routing every other late credit follows) once it is
  not. Two stamps at ingress — the count that holds the era open, and the
  era id that tells the eventual credit where home is.

  **On an existing deployment BOTH counters start WRONG, and must be backfilled
  before any terminalization — into a CONSERVATIVE BOOTSTRAP ERA, because
  "its era" is not derivable from current storage.** `RewardEntry` carries
  a day range and no era field (`LibVaipakam.sol:2451`), and the rotation
  state retains only the last nonzero Base deployment and a boolean — so
  on a deployment that changed role or source BEFORE this upgrade, an
  operator-SELECTED assignment can place an old obligation outside the
  counter guarding its backing, and one era terminalizes and releases
  funds before that obligation is absorbed. The backfill therefore
  assigns **every unstamped pre-upgrade obligation, and the matching
  backing, to ONE bootstrap era** that follows the retired-era rules
  (carried balance, both counters, no terminalization until ITS
  conditions hold); a FINER assignment is permitted only where immutable
  per-day source evidence proves it — the same evidence bar as every
  other privileged attribution in this design.** Every pre-upgrade `rewardEntries` row bypassed
  the new increment paths, so a retiring era's liability counter reads zero
  while old claims and sweeps are still live — and the first role transition
  would satisfy the O(1) terminal check and **release their backing
  prematurely**. Maintaining the counters for future mutations is not enough: a
  **paused, paginated backfill** assigns every existing outstanding component
  (and every open classification) to its era, and **role changes and
  terminalization are gated until that initialization is finalized** — the same
  high-water-mark completion proof as the other scans. A counter is only as good
  as its opening balance.

  ⚠️ **"Read back" is not an executable condition at scale.** `rewardEntries` is
  append-only and unbounded, so a single terminalization call that walks the era
  eventually exceeds the block gas limit — **permanently stranding the surplus**
  — while checking a subset can release backing before another obligation is
  absorbed. So terminality is established by an **incrementally maintained
  per-era outstanding-liability counter reaching zero**, or by the same
  **paginated high-water-mark scan** slice 1 uses, with the additional
  requirement that **membership cannot grow between the proof and the move** (a
  retired era admits no new obligations, so the high-water mark is genuinely
  final — which is what makes pagination sound here and not in slice 1's
  live-id case). The counter is preferable: O(1) to check, and it cannot be
  raced. ⚠️ **Crossing the expiry horizon is NOT the terminal**, and an
  earlier revision accepted it as one: the permissionless sweep may not have run
  yet, so releasing the era balance then lets a live claim spend it, after which
  the pending sweep either fails for want of era funding or consumes unrelated
  live funding. It also contradicts this note's own rule that an expired
  obligation stays live until its reward-specific absorption completes.
  **Fully processed, with the absorption recorded — not merely due.** after which
  the unused remainder moves to **live headroom** (it is delivered reward funding,
  and the era that scoped it is finished) — **but NOT while the chain is
  `Detached`.** The matrix keeps a `Detached` live bound at zero, so crediting
  there makes nothing usable, and the next effective role change carries that
  live residual into yet another retired-era balance while the new era starts at
  zero: the surplus **cycling through an obligation-free era** instead of funding
  anything.

  So while `Detached` the remainder goes to a **pending recovery position**,
  credited to live headroom only once an active Canonical or Mirror era exists —
  or it is repatriated. The rule: a terminal surplus is credited to a live era or
  held, never to an era that cannot spend it. Retiring the obligations without dispositioning the money is the same
  half-measure as retiring the counter without moving the backing.

Retiring a claim on money without deciding where the money goes is the shape this
whole note exists to reject — and offering two under-specified branches was that
shape one level up.

⚠️ **Closure 3 cannot land "first and alone" on an existing canonical
deployment.** The matrix's canonical cells switch `deliveredFreshBound`, the
sweep allowances, the paid-delta recording and executability from `max` to the
delivered bound — but canonical `received`, its zero-headroom migration and its
funding writers all arrive in **slice 4**. Landing the matrix first therefore
moves every canonical reward consumer from `max` to an **uninitialized zero**
and freezes them all.

So either **slice 4 and the ledger migration sequence BEFORE these matrix
cells**, or the independently deployable piece is scoped to **`Detached`-only
behaviour** — and in that case it must not be called closure 3, because the
canonical column is where the bound actually binds.

⚠️ **`Detached`-only scoping is safe ONLY with the four-state resolver above.**
Under the old three-state definition it is not an independently deployable
piece at all: `arb-sepolia` and `bnb-testnet` are live in the
`!canonical && baseChainId == 0` state today, so a `Detached`-only change
freezes both — the same freeze this note reserves for the canonical column,
reached through the column nominated as safe. The `Unconfigured` role is what
makes the scoping claim true, and it must land in the same change.

**Transition tests are required in BOTH directions**, since rows 8–10 are the
only sites that mutate the role: entering `Detached` must retire the delivered
residual (or an old residual is reusable on reattachment), and leaving it must
start from zero rather than resuming a stale figure.

#### The fourteen boolean readers are NOT the whole role surface

The audit above enumerates the readers of `isMirrorRewardChain`, and treating
that as the role surface is a mistake of the same shape as enumerating the
balance's owners — it audits the sites that ask the question, not the sites the
answer should govern.

**The value-bearing receive ingresses do not read the predicate at all.**
`RewardRemittanceFacet.onRewardBudgetReceived:846` and
`onCompensationBudgetReceived:1039` are callable by the configured receiver
regardless of role — `RewardRemittanceFacet` contains exactly one
`isMirrorRewardChain` reference, and it is row 7's `sendRemitAck`. So while a
chain is `Detached`:

1. a delayed packet arrives and **credits receipt, pool and recycle state**;
2. row 7 then **rejects the acknowledgement**, because acking is mirror-only;
3. the role transition (rows 8–10) retires the fresh residual **without
   unwinding the receipt-level mutations step 1 already made**.

The packet is then stranded, or — worse — its credited state consumes later
delivery after reattachment. Nothing in the fourteen rows prevents this, because
none of them is on that path.

**Chosen: the ingress REFUSES while `Detached`.** An earlier revision named two
options and delegated the choice, which leaves a fund-safety decision to
implementation — and the two need different transport guarantees, receipt and ack
behaviour, storage, unwind logic and reattachment transitions, so "either" is not
a specification.

The complete lifecycle, since half-describing it is what left the previous
revision unimplementable:

0. **The ingresses accept only their INTENDED era, not merely "not
   `Detached`".** Gating on `Detached` alone leaves the direct Mirror→Canonical
   promotion open: an in-flight remittance lands after the transition and credits
   the **new canonical era**, even though `fundRewardPool` is defined as
   canonical `received`'s only ingress — and the mirror-only acknowledgement then
   reverts under row 7, so the packet is credited and unacknowledgeable. Each
   ingress therefore checks the era it was addressed to and rejects anything
   else, or the transition quarantines in-flight packets keyed to the retired
   era. `Detached` is one case of this rule, not the rule.

   ⚠️ **Refusal is only safe while the condition can clear, and after a
   PERMANENT promotion it cannot.** The `Detached` case retries after
   reattachment; a direct Mirror→Canonical promotion never restores the Mirror
   role, so the packet can never pass the ingress gate — and since CCIP has no
   maximum lifetime, the source-side reservation cannot obtain a
   never-will-execute terminal either. **The remittance and its reservation both
   stick indefinitely.**

   So a permanent role change is not a refusal case at all — and for the LEGACY
   lane, "drain first" is not available either: §5c proves there is no on-chain
   way to establish that lane has drained. So the precedence is explicit:

   - **d2 and V3 lanes:** drain first (their reservations are observable), or
     quarantine keyed to the retired era.
   - **Legacy lane:** quarantine — but **into the separately backed,
     NON-FINALIZED transport epoch, not into the retired era's own ledger.** An
     earlier revision keyed the quarantine to the retired era, which collides
     with that era's terminal: the legacy lane never provably drains, so the era
     would either stay non-terminal forever (its surplus stranded) or release
     early and have a late packet create an unfunded liability in a finalized
     era. The transport epoch has no terminal and needs none — it is backed
     packet-by-packet by what each late arrival delivers, terminalization does
     not depend on it, and its reconciliation is the standing legacy epoch that
     already never closes.

     **And it is CONSUMABLE, not just backed.** Storage without a debit path is
     stranding with better bookkeeping: the enforcement rule reads
     `eraBalance + liveHeadroom`, and a separate transport epoch appears in
     neither term. So the transport epoch's balance is **readable as a third
     term by the obligations its packets TARGET** — a retired-era claim or sweep
     whose funding arrived late draws `transportEpoch(target) → eraBalance →
     liveHeadroom` in that order, debiting the packet-backed balance first.

     **A classification exit that lands AFTER the addressed era finalized
     routes to the RETIRED era's carried machinery — never to a
     resurrection, never to the live ledger.** The transport epoch
     deliberately does not block its era's terminalization, so a late
     packet can still be classifiable when the era's terminal proof has
     run and its surplus is released — and the universal ingress-era
     rule then points at a finalized balance (crediting it resurrects an
     era after its terminal proof) while the live ledger is forbidden by
     the same era binding. The destination is the one built for exactly
     this — split by whether the addressed era has actually FINALIZED.
     A RETIRED-but-unfinalized era (carried balance live, terminal proof
     not yet run) takes the credit into that carried balance, normally.
     After FINALIZATION nothing may credit the era at all — the terminal
     proof asserted its obligations complete and its surplus is gone, so
     a late credit either resurrects state behind a completed proof or
     strands (no consumer, no repeatable terminal). Post-terminal shares
     go to **component-appropriate non-finalized destinations**: the
     fresh share to the pending recovery position under the batch's key
     (exiting through the registered writers), the recycled share to the
     global recycled bucket through its protected ingress — recycled is
     not era-bound, so no era rule is violated. Never a finalized era
     row, never an era it was not addressed to.

     **A legacy kind-2 BROADCAST is not transport material at all — the
     epoch is packet-backed FUNDING, and a broadcast carries STATE.** A
     state-only broadcast installs day/era state and reserves
     obligations; no transport-epoch operation can safely "apply" that,
     so routing one into the epoch just parks a thing the epoch cannot
     digest. A parked legacy broadcast follows the PARKED-MESSAGE lane
     instead — **with no era-recovery attempted, because the legacy wire
     cannot supply one**: it carries neither era nor message id, and a
     reverted receipt leaves no destination stamp, so "the era it was
     addressed to" is not a recoverable fact. The rule needs no such
     fact: on retry the broadcast is **applied ONLY if the intended-era
     gate accepts it against the LIVE era** — acceptance IS the
     authentication that it still belongs — and refused otherwise, back
     to parked. And the tombstone is **AVAILABLE BEFORE FINALIZATION — it IS the
     parked lane's drain for an era-unroutable broadcast**, not a
     consequence of the terminal it would otherwise deadlock: the
     terminalization rule requires the parked lane drained BEFORE the
     era finalizes, so a tombstone gated on finalization parks the
     broadcast forever and blocks the very terminal it waits for.
     **And the association runs on RECEIPT TIME, because "the addressed
     era" is not a recoverable fact**: parking is committed state, so
     each parked entry carries its own local id and receipt stamp, an
     era's terminal requires **no parked entry received BEFORE THE NEXT
     ERA OPENS outstanding** — the boundary is the next era's opening,
     NOT the retirement watermark, because the very broadcasts this lane
     exists for typically arrive while `Detached`, AFTER retirement: a
     watermark-bounded gate ignores exactly the delayed packets it was
     built to hold, finalizing the era over a parked state-bearing
     broadcast. **And the boundary gates only the TERMINAL — it never
     certifies a later arrival as belonging to the new era.** A legacy
     broadcast still in CCIP when the next era opens carries no era and
     no message id, so after reattachment it is indistinguishable from
     a fresh-era broadcast, and the legacy lane has no provable source
     terminal that could rule it out; treating the opening as proof of
     membership would install old-era day state after the prior era
     finalized. So an era-less legacy broadcast FIRST RECEIVED after
     the next era's opening is **QUARANTINE-ONLY**: it parks and exits
     solely by tombstone with a recorded disposition — the live-era
     gate's apply branch is closed to it, permanently. The
     tombstone discharges the parked ENTRY by its id — no unknowable
     era named, no wrong terminal releasable. Once
     a retry has been REFUSED by the live-era gate (the evidence it
     does not belong to the live era), the operator records the
     disposition and the entry is
     **tombstoned** (likewise on
     permanent promotion past the mirror role) (its accrued
     obligations acknowledged as unservable, its source-side
     implications released through the charged-side machinery), never
     applied under a wrong accounting boundary.

     **A batch with UNARRIVED listed days is drawn LAST — necessity only,
     inverting transport-first for exactly those batches.** A listed
     member day whose broadcast has not landed is not a "known unmet
     obligation", so the contested-allocation machinery cannot see it —
     yet the design itself says these broadcasts arrive late: an early
     obligation draining a shared batch transport-first leaves the late
     day unfunded though other sources covered the early one. So an
     arrived obligation draws such a batch only for what its OTHER
     eligible sources cannot cover — **and this necessity constraint is
     part of ON-CHAIN ASSIGNMENT VALIDITY, not a default a preparer can
     override**: a plan drawing from an unarrived-day batch while
     era/live, bucket, or fully-arrived-batch funding could cover the
     same need is INVALID (the check reads balances the chain already
     holds), because such an allocation is invisible to the contested
     machinery and would settle immediately over the late day's only
     backing. **And the check runs AGAIN AT SETTLEMENT, against the
     balances of that moment** — a draw validly necessary at the
     pinned snapshot stops being necessary when live or bucket funding
     arrives before settlement, and a challenger cannot displace it
     (same coverage is not a strict superset), so snapshot-time
     validity alone lets the plan consume the unarrived day's only
     backing while cheaper funding sits unused. A drawn leg failing
     settlement-time necessity is refused and re-covered from the
     now-available funding in the same settlement pass — by
     construction that funding suffices for the need the batch would
     have covered. The transport-first rule is qualified the same way — it
     never applies to a batch with unarrived listed days. The batch's
     remainder stays for the
     unarrived days until they arrive, terminal, or are dispositioned —
     and a late day still short then follows the late-obligation
     machinery as before.

     **The transport balance is UNTYPED, and consuming it writes NEITHER
     the fresh nor the recycled ledger.** The wire authenticates only the
     aggregate, so exposing a mixed packet's whole balance to a targeted
     FRESH claim would classify by consumption — 10 tokens spent as fresh
     on the strength of an assertion the fresh-evidence rule below exists
     to refuse. A targeted obligation's transport draw is therefore a
     **TOTAL-OBLIGATION debit**: it pays the obligation's amount from the
     packet's aggregate and publishes nothing — no fresh headroom, no
     recycled custody, no `received` write (the packet was delivered FOR
     those obligations; paying them is what the aggregate is). And the
     same typing rule governs every EXIT: a pending-to-live drain of an
     unsplit remainder cannot credit `received` (that is fresh publication
     by another door) — the remainder first passes CLASSIFICATION under
     the fresh-evidence rule, or leaves untyped through repatriation.

     **`transportEpoch(target)` resolves through the BATCH, because the legacy
     wire is batched and carries no per-day split.** A legacy remittance is
     `abi.encode(uint256[] dayIds, uint256 total)`
     (`RewardRemittanceReceiver.sol:221-223`) — one aggregate over many days,
     while each legacy broadcast names only its own `dayId` — so a per-target
     balance cannot be constructed from the wire at all: crediting the
     aggregate to every listed day duplicates the backing, and inventing a
     split asserts a fact the packet never carried. The epoch's unit is
     therefore the PACKET: one balance per batch, bounded by that packet's
     **`actualReceived`** (never the declared total — short delivery must
     shrink the funding, not the obligations), with the listed `dayIds` as a
     MEMBERSHIP filter. A targeted obligation draws from the batches that
     list its day — and **the contract checks the VALIDITY of an
     assignment, never its optimality: an assignment is valid when each
     unit draws from an eligible batch within its balance AND the
     unarrived-day necessity constraint holds (no draw from a batch
     with unarrived listed days that other available funding could
     cover — ONE validator contract, per the necessity rule below), with
     fewest-remaining-member-days-first (oldest on ties) as the DEFAULT
     a preparer may override within those constraints.** No local greedy survives overlapping
     memberships — oldest-first starves the shared-batch case, and even
     degree-ordering falls to `X={A,B}, Y={A,C}, Z={C}` with unit
     demands, where spending tied-degree X on A strands B though
     Y→A, X→B, Z→C settles all three. Feasibility over overlapping sets
     is a matching problem, and matching belongs OFF-chain: the
     permissionless preparation operation computes a
     feasibility-preserving assignment over the known obligation set,
     the chain verifies only validity — **and a CONTESTED allocation
     cannot settle irreversibly before it can be outdone**: a staged
     draw from a batch listed by a known UNMET obligation's day waits
     out a short challenge window before final settlement, during which
     a superseding plan displaces it by **covering a strict SUPERSET of the
     incumbent's covered obligations — every one of them, plus at least
     one more — with plans PAGINATED so block limits cannot cap
     coverage** (a raw count comparison lets a challenger WIN 2-to-1
     while dropping the one obligation whose scarce batch has no
     alternative — spending that batch on a small claim, adding a
     flexible-funded second, and stranding the incumbent's beneficiary
     irreversibly; superset coverage cannot regress any already-covered
     member): a plan is a committed root over assignment pages —
     **shadow-validated against a PINNED PRE-INCUMBENT snapshot, then
     activated ATOMICALLY**: challenger pages verify against the batch
     balances as they stood before the incumbent staged (the incumbent's
     debits neither block the challenger's use of the same batch nor
     double-count as available — the two plans never coexist against
     live balances), the challenge completes only when every committed
     page has been verified — **and a valid challenger COMMITMENT
     landing inside the window SUSPENDS incumbent settlement** until the
     challenge completes or its own bounded verification deadline lapses
     — **a deadline SIZED TO THE COMMITTED PAGE COUNT, not a constant**:
     the commitment authenticates its page count, and the deadline is
     base-plus-per-page with inclusion slack, because a fixed deadline
     makes any valid superior plan wider than it UNVERIFIABLE — the
     challenger lapses mid-check and the inferior incumbent settles
     irreversibly, consuming a scarce batch. **And the declared count is
     NOT attacker-chosen: it is CAPPED at commit time by the SNAPSHOTTED
     WORK.** A plan's pages enumerate draws over the pre-incumbent
     snapshot's batches and obligations, so the largest count any real
     plan can need is derivable from the snapshot's recorded domain size
     (a counter the domain already maintains O(1)); a commitment
     declaring more than `ceil(size / pageSize) + slack` is refused
     BEFORE it takes the slot. **And no FIXED protocol ceiling sits above
     the formula** — an earlier revision added one as a backstop, but the
     snapshot can legitimately be wide (the legacy lane mints arbitrarily
     many small batches), and a ceiling binding below the snapshot's real
     need makes the complete plan INEXPRESSIBLE: an incumbent fills every
     permitted page while omitting one coverable obligation, the strict
     superset needs one page more than the ceiling allows, and the
     inferior incumbent settles — the always-expressible guarantee broken
     by the guard rail. The snapshot-derived cap needs no backstop: its
     input is the chain-recorded domain size, not anything an attacker
     declares. Without the cap, page-proportional time is an attack
     surface by itself: declare an enormous count, occupy the slot, and
     the linearly-scaled bond buys an arbitrarily long freeze of every
     unrelated obligation, repeatable after each forfeiture. With it,
     the longest freeze any occupant can buy is the honest verification
     time for the domain's ACTUAL size. The BOND scales with the
     committed page count by the same rule, so the freeze a wide
     commitment buys is linearly paid for and forfeited on lapse
     — page-proportional time without page-proportional stake would let
     a staller commit a huge count for a long free freeze
     (pagination lifts the per-transaction cap, not the number of
     transactions a window can hold; without the suspension the
     incumbent settles mid-verification and the
     cannot-settle-before-outdone invariant is a race) — **through ONE
     BONDED exclusive challenger slot — and the SLOT ITSELF is the
     freeze, a single O(1) transport-domain flag, not a per-batch
     mark**: a paginated plan names an unbounded number of batches, so
     the commitment transaction cannot enumerate and mark each one
     frozen, a root alone cannot let an ordinary draw prove its batch
     ABSENT from the committed set, and freezing batches only as pages
     verify leaves the unprocessed snapshot balances mutable — the
     under-backed activation race by another door. While the slot is
     occupied, ALL final settlements and new draws across the contested
     obligation's transport domain defer (one flag, read by every
     settlement and draw path), because the pre-incumbent snapshot the
     pages verify against is only meaningful while those balances hold
     still. The freeze is global but BRIEF — bounded by the challenge
     deadline the bond already enforces — and the uncontested world's
     bounded delay is priced by the bond and funded by its
     forfeiture. A commitment posts a bond
     forfeited if the challenge lapses unfinished, and a second
     challenger waits for the slot (a bare commitment proves nothing
     about coverage, so free suspension let anyone stall every contested
     allocation with unfinishable roots at gas cost — the bond prices
     the delay, the exclusivity bounds it, and the forfeiture funds the
     obligations the stall delayed). **And every lapse or loss is
     followed by a SETTLEMENT-ONLY GRACE before the slot can be
     retaken**: capping and pricing each occupation bounds one round,
     not the number of rounds — a forfeiture-willing attacker could
     otherwise re-commit the instant a deadline lapses and keep every
     settlement, sweep, and era terminalization deferred forever, buying
     round after round. During the grace the domain flag clears for
     settlements and draws (deferred work executes; incumbents ready to
     settle settle) and no new commitment is accepted; its length is
     bounded and proportional to the work deferred during the freeze.
     So repeat occupations alternate a paid, bounded freeze with a
     window of guaranteed progress — indefinite deferral is structurally
     unavailable at any bond budget. The activation is an **O(1) ACTIVE-ROOT switch**: each plan's staging
     lives under its own root with per-plan shadow accounting, the
     switch changes which root is ACTIVE in one write, stale-plan state
     is inert from that instant (every consumer checks the active root),
     and the loser's staging unwinds lazily through bounded resumable
     steps afterwards — a per-batch replay of both plans' debits and
     references in one transaction would reintroduce the block-gas wall
     pagination exists to remove, and no partially switched allocation
     is ever observable because activity keys on the root, not the
     unwind Coverage is thereby unbounded by
     any single block and "covers strictly more" is always expressible —
     and expressible IN TIME, since page-staging against live balances
     would have let the incumbent's own debits make the superior plan
     unsubmittable before it settled.
     (Two earlier displacement rules each failed: raw strictly-more
     collapsed when one block bounded a plan's size, and the per-batch
     dominance test that replaced it rejected genuine improvements —
     `X={A,B}, Y={A,C}, Z={B}` with incumbent `Y→A`: the superior
     `X→A, Y→C, Z→B` INCREASES contested-X usage and fails dominance
     while making every known obligation feasible. Pagination dissolves
     the block-limit premise, so coverage comparison — which that
     superior plan wins 3 to 1 — is again the whole test.) Uncontested allocations
     settle immediately —
     "outdone later" is no remedy once X is spent on A and B's only
     source is gone. Permissionless improvement, on-chain
     verification, no hardcoded
     greedy to beat — **through a per-day CURSOR that advances past
     exhausted batches permanently, because a bare oldest-first scan is
     unbounded on a hot path**: the legacy lane can mint arbitrarily many
     small batches listing one day, and a claim or permissionless sweep
     forced to traverse that whole history exceeds the gas limit,
     permanently blocking the obligation and its era's terminalization
     behind backing that exists. Each day keeps an arrival-ordered batch
     index and a consumption cursor — **"arrival-ordered" here is this
     plan's original wording and was NOT built that way; see correction (a)
     in the 3b-i landed note, which keeps the array a membership set and
     returns arrival as data. Do not read cursor position as oldest-first.**
     Allocation resumes at the cursor,
     and **exhausting a WITHIN-CAP batch updates EVERY member day's index
     in that act — the atomic rule holds ONLY under the ingress fan-out
     cap; an admitted OVERSIZE packet takes the resumable `RETIRING`
     path below as its SOLE retirement rule, and the settlement that
     exhausts it COMMITS WITHOUT attempting the full fan-out** (those
     per-member writes are exactly what this section shows exceeding
     the destination block gas limit — requiring them atomically for a
     packet the design deliberately admits would park the exhausted
     batch at the front of every member cursor forever, the permanent
     bounce one step later). **The `dayIds` fan-out is BOUNDED AT
     INGRESS**: "wire-bounded"
     alone is not a bound, since the remitter supplies any nonempty list
     and a batch that fit the source transaction can exceed the
     destination's gas limit when retirement writes one index per
     member — never retiring, parked at the front of every member
     cursor. The cap is enforced at DISPATCH (the send side refuses to build an
     over-cap packet), and the receiver **ADMITS any transport-authentic
     oversize packet through a COMPACT admission whose storage cost does
     not scale with the list** — a CCIP payload is immutable, so a
     receive-side refusal retries the same over-cap packet forever; and
     an admission that persists the full attacker-length `dayIds` array
     element-by-element can itself exceed the destination gas limit and
     revert before ever reaching `RETIRING`, the same permanent bounce
     one step later. Admission stores the aggregate, the token delta, and an
     authenticated commitment to the day list — **split by what the
     WIRE can carry, because the old formats carry no root**. A NEW
     wire version (d6 — the existing d5 shape is
     `(tag, dayIds, total, remitId, remitter, recycledShare)` and
     carries neither root nor extent, so reusing its tag would fail
     in-flight d5 packets forever or leave them page-unauthenticated;
     **a d5 packet is never admitted as a batch in any case** — its
     components are typed on the wire and credited to the shared
     live/bucket ledgers at ingress, so it holds no batch balance to
     index and the admission question does not arise for it, per the
     one-accounting-path rule in §5d's transport-epoch plan. An earlier
     revision of this parenthetical said d5 packets take the compact
     flat-hash path "exactly as the older wires are", which would have
     made one delivery spendable through both the batch and the ledgers
     it was already credited to (Codex #2224 r2, r3). The compact path is
     for the UNTYPED pre-d6 wires, whose value is in no shared ledger)
     embeds a **Merkle root over
     fixed-size chunks TOGETHER WITH the authenticated EXTENT — element
     count, chunk count, and the indexed-leaf encoding** (a root alone proves a
     submitted chunk belongs to SOME tree, never that every member day
     has been seen: accepting a subset omits legitimate targets, and
     waiting for unspecified more strands the packet). Each
     materialization call supplies one bounded, INDEXED chunk plus its
     proof — O(page) verification — and completion is tracked against
     the authenticated extent: the batch becomes allocatable, and its
     retirement terminal reachable, only when every indexed chunk
     through the committed count has landed. An OLD-wire over-cap packet cannot be given a root the
     payload does not carry (a later-supplied root is invented
     membership), so its admission stores `keccak(payload)` — computed
     once over calldata the transaction already paid for, LINEAR-CHEAP
     next to the per-element storage writes that were the actual gas
     wall — and each materialization call **re-supplies the full
     payload as calldata, verifies the flat hash (linear, cheap), and
     writes only its bounded page of storage**. The arithmetic is the
     point: a packet whose full index writes burst the block holds
     thousands of days at ~20k gas per slot, while re-hashing its
     ~tens-of-KB payload costs well under a million — every page call
     affords the verification, none affords the writes, which is
     exactly the split this mechanism makes. The packet is safe and
     accounted from the first transaction, and its per-day machinery
     arrives page by page, each page authenticated against the stored
     commitment. Resumable retirement: bounded index-updates per
     call, batch marked RETIRING and skipped by allocation meanwhile. Exhaustion
     happens once per batch, so the removal cost is paid once by the
     settlement that exhausts it, not rediscovered by every other listed
     day's next scan (a cursor advanced only by its own day's draws
     leaves day B skipping the corpses of everything day A consumed —
     the unbounded scan by another door). A settlement touches at most
     the batches it draws from plus the ones it retires; a **hard
     per-call scan cap with resumable cursor advance** backstops the
     bound — a call that hits the cap advances the cursor and returns
     retryable rather than reverting. **And a capped call that has
     already DRAWN stages its draws obligation-bound rather than
     dropping or orphaning them**: draws persisted loose remove packet
     backing with no completed settlement, draws reverted leave the next
     retry facing the same live batches with no progress — so partial
     draws land in a per-obligation staging allocation (debited from the
     batches, credited to no one), each retry adds to it, and the final
     call settles the staged total atomically with the obligation —
     **with the EXHAUSTION transitions (member-day index advances,
     `transportConsumed` increments) deferred to that final
     settlement**: staging moves balance only. Fire them at staging time
     and a cancellation has nothing clean to reverse — the indexes have
     advanced past the batch for every member day and the packet budget
     is spent, so the restored balance is skipped by every future scan
     and rejected by the combined bound, stranded twice over. Deferred,
     a cancellation simply returns the staged amounts to batches whose
     indexes never passed them and whose budget never counted them —
     nothing to reverse. Retries resume from the staging record (which
     names its batches) rather than re-scanning, keeping the bound.
     **And a batch with OUTSTANDING STAGING REFERENCES cannot be retired
     by anyone** — staging increments a per-batch reference count that
     defers the exhaustion transitions for EVERY consumer, not just the
     stager: otherwise B stages-and-settles the other half of A's batch,
     the zero available balance lets B fire the member-day index
     advances, and A's later cancellation restores 5 into a batch every
     cursor has passed — stranded by a neighbour. The last reference to
     resolve (settle or cancel) fires the retirement if the balance is
     then zero; until then the batch reads empty-but-referenced and no
     index passes it. **And a staging record carries a DEADLINE, past
     which anyone may unwind it** — the claim entry points are
     caller-bound, so without permissionless expiry a claimant who
     stages the oldest batch's remainder and stops (malice, a lost key,
     a later sanctions flag) holds every obligation sharing those days
     hostage and the era never terminalizes. Expired staging unwinds
     exactly as a cancellation does — balance back to its named batches,
     references decremented, nothing half-paid — and the deadline is
     generous enough for honest retry chains (a bounded multiple of the
     retry cadence). **And an unwound stager does not go first in line
     again — with the cooldown keyed to the BATCH, not the obligation**:
     an obligation-keyed rule falls to a claimant controlling two
     eligible obligations, alternating A and B across expiries with each
     observing "its" cooldown while the batch never breathes. During the
     priority window after **ANY non-settlement release of a live
     staging allocation — permissionless expiry AND voluntary
     cancellation alike** — **the
     restored coverage is DIRECTLY CONSUMABLE by any competing
     obligation's settlement**, and for a competitor too large for one
     bounded scan, **consumable through PRIORITY-MODE STAGING: an
     obligation-bound reservation that DEBITS its amount from the
     restored coverage into staged form** — under the ordinary
     staged-balance conservation and unwind rules, so only the
     UNRESERVED REMAINDER stays directly consumable — **and it holds
     cursors: member-day indexes do NOT pass a batch with outstanding
     priority reservations** (an earlier phrasing said "no cursor
     block", which contradicted the retirement-deferral rule outright:
     advance the cursor past a fully-reserved batch and an expiry
     restores into a batch that member never revisits). What the
     reservation does NOT hold is an exclusive lease — others consume
     the batch's remaining balance freely — and it DOES carry
     **non-locking packet provenance** (packet id, batch id, per-leg
     amounts) and counts in the batch's RETIREMENT-DEFERRAL references:
     settlement must charge the right packet's leg counters, and an
     expiry must restore into a batch no member-day index has passed —
     "no batch reference at all" would let the batch retire under the
     reservation and strand both. And priority-mode is
     **NON-RENEWABLE per (obligation, batch) and FIFO by preparation
     age**: one priority reservation ever — an obligation whose
     reservation expires unsettled is permanently ineligible for
     priority mode on that batch — because an attacker with two prepared
     obligations could otherwise atomically unwind A and priority-stage
     under B, alternating forever; non-renewability burns each
     controlled obligation once, the finite pre-aged inventory drains,
     and FIFO puts the oldest blocked competitor first at every burn.
     Ordinary
     leases on that batch resume only after the window closes and any
     priority-mode reservations resolve.
     (Expiry-only was one round's scope: cancel-just-before-deadline
     and atomically restage re-created the hostage with no expiry ever
     firing.) This is
     what actually kills the hostage: a stage-first priority rule loses
     to serialization (pre-age obligations A and B, let A's lease
     expire, stage instantly through equally-old B — the window's
     "alongside" is no defence when one transaction takes the whole
     balance first), where a settlement that needs no lease cannot be
     outrun by re-leasing at all — the attacker can hold coverage only
     until expiry, and at expiry anyone ready to SETTLE simply does.
     Per-obligation cooldowns still apply to the expired lease's own
     obligation. Honest stagers
     who settle within the deadline never meet any of this. Staged allocations are release-on-cancel, so a
     dead obligation cannot strand what it staged. Bounded, resumable, and nothing
     half-paid — three properties, one mechanism. So
     conservation holds per packet — listed days can
     contend for an aggregate, because an aggregate is what the wire
     delivered, but no day outside the list can touch it and no token is
     counted twice. Remainder, pending-recovery keying, the restore path and
     the post-drain acknowledgment all follow the batch: the pending entry is
     `(batchId, dayIds, amount)`, and a late obligation restores through its
     day's membership. Any
     remainder after the currently-known targeted obligations terminate goes to
     the **pending recovery position — NEVER directly to live headroom**, for
     two reasons an earlier revision missed at once:

     - **The target set can still grow.** A legacy remittance can arrive before
       its separately transported kind-2 broadcast, so "the obligations
       terminated" is only true of the obligations known so far — the unclosable
       lane can later install more day state for the same target, and a
       remainder already released to live headroom would leave those late
       obligations unfunded. The legacy lane cannot prove a per-target closure,
       so the remainder is **retained where it stays visible and recoverable**
       (and repatriation from the pending position remains available to the
       operator).
     - **A direct transport-to-live credit would be a FOURTH writer**, which the
       three-writer contract forbids. Routing through the pending position uses
       the already-registered **pending-to-live** writer — same machinery, no
       new ingress — and that writer's own gate (an active era, and a deliberate
       drain of the position) is the right severity for money whose obligations
       may not be finished — **plus one gate that route cannot inherit:
       CLASSIFICATION. The pending-to-live writer credits fresh `received`,
       so an UNTYPED remainder must never reach it** — draining a
       still-unclassified legacy remainder through that writer publishes
       recycled-or-unknown value as fresh headroom, exactly what the
       pending-to-live rules later forbid, and fresh claims then consume
       backing belonging to the recycled side. A remainder whose
       fresh/recycled split is still unknown has exactly two exits:
       restoration into its batch's transport epoch (staying untyped), or
       repatriation. The pending-to-live drain is available only AFTER the
       reconciliation records the split, and only for the fresh share it
       recorded.

     **And the remainder keeps its BATCH identity inside the pending
     position — the move must not launder away the association the first
     reason above depends on, and "keyed by target" was the wrong key.** An
     earlier revision routed the remainder to the pending position as one
     undifferentiated balance (stranding it); the correction re-keyed it by
     TARGET, which the batch model above then falsified — no per-day amount
     exists on the wire, so splitting an aggregate remainder into target
     entries either invents an allocation or duplicates backing, exactly
     what batch keying was introduced to prevent. The association that must
     survive the move is the batch's: the debit order reads
     `transportEpoch(target) → eraBalance → liveHeadroom` with the first
     term resolving through batch membership, so once the batch's epoch is
     zeroed, a late kind-2 broadcast's obligations can no longer reach the
     money retained FOR them. So:

     - The pending entry records **`(batchId, dayIds, amount)`** — the
       batch, its membership filter, and its undivided remainder. A late
       obligation whose day is IN a parked batch's membership first
       **restores that batch's pending remainder into its transport
       epoch** — a bounded reversal of the move, debiting the pending entry
       by at most what it holds; not a fourth live-headroom writer, because
       it feeds the transport epoch, whose consumption path is already
       specified — and then settles through the normal membership-filtered
       order.

       **And the transport-funded portion is THREADED THROUGH the claim's
       ledger accounting, or the chokepoint rejects what the third term
       admitted.** `_deliverReward` is separately required to charge a
       claim's fresh component against the delivered ledger — so a claim
       fully funded by a transport batch (zero era/live headroom, 10 in a
       matching batch) passes the three-term check and then fails the
       chokepoint against zero, and one with partial ledger headroom is
       charged TWICE for the transport-paid share. The settlement records
       the split — `transportPaid / eraPaid / livePaid` — and each
       downstream chokepoint (delivery, sweep, absorption accounting) sees
       only ITS residual component: the transport-paid share reaches no
       delivered-ledger or bucket check, because the aggregate it drew
       from was never published into either ledger. **A transport-funded ABSORPTION recycles in place — there is no
       claimant to transfer to, so "reaches no bucket operation" would
       DROP the tokens.** An expiry or forfeiture funded by a matching
       batch keeps its tokens in protected custody; excluding the
       transport-paid share from absorption accounting debits the batch
       while crediting nothing, leaving the tokens attributed nowhere and
       `recycleBucket` undercounted. So: a claim's transport-funded share
       transfers OUT to its claimant, but an absorption's performs an
       **in-holder transport→recycled attribution transfer** — the
       batch's balance decrements, the recycled row increments, the
       commitment releases — the absorption analogue of the
       fresh→recycled rule.

       **And the per-day pass runs over DECREMENTING shared typed
       capacities — each day's shortfall is computed against what the
       EARLIER days left — with scarce transport allocated by
       SYSTEM-WIDE typed-source contention, not local shortfall alone.**
       A local tie rule starves later days: A before B, A needing 5F/5R
       with a matching 5-batch, B needing 5R, live fresh 5 and bucket 5
       — A's local shortfalls are both zero, fresh-first parks the
       batch on fresh, the bucket drains on A, and B reverts against
       nothing while a feasible assignment existed (A: live fresh +
       transport recycled; B: bucket). So the pass FIRST totals each
       typed source's remaining demand across the whole obligation,
       and each day's matching transport relieves the leg whose typed
       source carries the greater system-wide deficit (ties
       fresh-first). **The exchange argument holds ONLY while every typed source is
       SHARED — membership-constrained batches break it.** Day A
       needing 1F/1R with an A-only 1-token batch, day B needing 1F
       with a B-only 1-token batch, shared 1F/0R: both system-wide
       deficits are 1, fresh-first parks A's batch on fresh, and A's
       recycled need fails against a batch B's membership cannot serve
       — while A-batch→recycled, B-batch→fresh, live-fresh→A settles
       everything. With per-day batches the leg assignment is a
       bipartite feasibility problem, so the deterministic pass is the
       DEFAULT, not a completeness claim: it is what settlement-direct
       and `_entryExecutableNow` run, it finds a feasible assignment
       whenever one exists over shared sources alone, and where
       membership constraints defeat it the JOINT leg allocation is
       supplied as part of a staged PLAN — computed off-chain, checked
       on-chain by the same balance, membership, and necessity rules
       (validity-not-optimality, as everywhere in this machinery). A
       fully-backed claim the default pass cannot settle is exactly
       what the permissionless-preparation path exists to settle.** Days A
       and B each needing 5/5, with 5 live fresh, 5 bucket, and a
       matching 5-batch per day: independent evaluation sees both typed
       legs "funded" twice, assigns no transport, and the aggregate
       10/10 residual fails against 5/5 — total backing exactly
       sufficient, claim rejected. One deterministic pass in day order,
       consuming the shared era/live and bucket figures as it
       allocates, transport covering each day's true residual —
       settlement and `_entryExecutableNow` running the SAME pass.

       **And transport coverage allocates PER MATCHING DAY before anything
       else, because batch membership is a per-day filter.** A claim
       spanning days A and B cannot apply a batch listing only B to A's
       need: coverage is computed day by day — the batches listing THAT
       day contribute, capped by that day's own component need — and only
       then do the residuals aggregate into the chokepoint charges. A
       batch-aggregate figure applied to the claim's aggregate marks the
       wrong day covered, leaving one ledger uncharged while another's
       protected custody is consumed. **Within each day's allocation,
       `transportPaid` carries TWO legs, because the components it pays
       are two.** A
       claim is fresh-pending plus recycled; a scalar transport figure
       leaves a 5-fresh/5-recycled claim with 6 transport-paid unable to
       say which 4 reaches which chokepoint — double-charging one ledger
       or preserving the wrong reserve, implementation's choice. The
       allocation **preserves transport-first per component while using
       SHORTFALLS only to split scarce transport** — two rules, in order.
       First: matching transport is DRAWN before era/live or bucket
       funding for whatever it is allocated to (the
       `transportEpoch → eraBalance → liveHeadroom` order is not
       optional — typed-covered components must not pull the shared era
       balance while their matching transport sits parked: claims A and B
       sharing 10 of era funding, with A alone holding a matching
       10-token batch, settle as A-from-transport and B-from-era, never
       A-draining-the-era). Second: when the untyped balance cannot cover
       both components, it is allocated by SHORTFALL — each component's
       need net of its own typed sources (era/live fresh; bucket
       funding), fresh-shortfall first on ties — so transport is never
       assigned to a component whose typed funding already suffices while
       the other component reverts against nothing. Blind fresh-first
       rejected fully-backed claims: 5-fresh/5-recycled with 5 live fresh
       headroom, an empty bucket, and a matching 5-token batch has enough
       total backing — live pays fresh, transport pays recycled — but
       assigning transport to fresh leaves the recycled residual against
       the empty bucket, reverting a claim the funding fully covers. Each
       leg's chokepoint sees only its own residual, as before. **The recycled leg additionally RELEASES its
       covered commitment without debiting the bucket** — a
       transport-specific retirement, exactly as the absorption branch
       already does: a broadcast that reserved 5 in
       `outstandingCommitRecycled` and was then paid by the batch would
       otherwise leave `consume(0)` retiring nothing (the commitment
       outstanding forever, suppressing spendable bucket funding for a
       terminal obligation) while an ordinary `consume(5)` debits
       protected custody that never funded this transfer. Release the
       commitment, touch no custody — the obligation ended, the bucket
       never paid.
     - A **repatriation, or an evidence-backed classification, of a parked
       batch remainder** — never the generic pending-to-live drain, which
       the typing rule above forbids for untyped value (this bullet said
       "pending-to-live drain (or repatriation)" for one round after that
       prohibition landed) — is a **deliberate operator disposition
       carrying a recorded acknowledgment, keyed by the batch**: obligations arriving for any of
       that batch's listed days afterwards are REFUSED to the extent they
       looked to that batch, never silently paid from live headroom. Same
       family as slice 0's shortfall disposition — the lane cannot prove
       closure, so choosing to stop waiting is an owner decision with its
       consequence written down.

       **And the refusal has a defined EXIT, or it is a permanent failure
       wearing an acknowledgment.** An earlier revision said "pending fresh
       funding through the registered writers" — but the registered writers
       feed LIVE headroom, which the same sentence forbids the refused
       obligation from consuming: funding could arrive forever without the
       refusal ever clearing, and an implementation would quietly fall back
       to the live funding the rule prohibits. The clearing operation is
       **batch-bound replacement funding: a delta-checked token transfer
       that atomically credits the batch's transport epoch and clears its
       acknowledgment** — the epoch-scoped sibling of `fundRewardPool`,
       feeding the transport epoch (whose consumption path is already
       specified) rather than live headroom, so the writer contract is
       untouched. **And the acknowledgment clears by AMOUNT, not by
       event**: the disposition stores the disposed remainder, replacement
       transfers decrement it, and obligations are admitted only against
       what has actually been re-funded — a 40-unit transfer against a
       100-unit disposed remainder funds 40 of obligations and leaves the
       refusal standing for the other 60, because the legacy target set
       can still grow and a first small top-up must not silently
       re-expose later obligations to era or live headroom. The refusal
       ends when the outstanding disposed amount reaches zero, not when
       the first transfer lands. The refused obligations then re-execute
       and settle through the normal membership-filtered order, bounded by
       the funded balance.

     So the flow is `transportEpoch(target) → targeted obligations` (the
     first term resolving through batch membership), and any batch
     remainder `→ pending recovery position, keyed by the batch`, exiting
     only through the membership-bound restore above, **evidence-backed
     classification, or repatriation — the registered pending-to-live
     writer is NOT an exit for an untyped batch remainder**, because that
     writer credits `received` and an unsplit legacy aggregate flowing
     through it is recycled-or-unknown value published as fresh headroom
     (the typing rule above, evaded through the pending position). A
     remainder that passes classification under the fresh-evidence rule
     exits as what the evidence proved; one that never can leaves
     untyped, through repatriation. If a deployment refuses to carry it, the honest
     alternative remains **disallowing the permanent transition while the
     unverifiable lane exists** — never promote-and-strand.

   Refusal with retry is for conditions that end — **with the LEGACY
   kind-1/kind-2 broadcast as the one exception that PARKS at detached
   receipt instead of reverting**: the tombstone protocol keys on the
   parked entry's local id and receipt stamp, and a reverted receipt
   writes neither — the retry after reattachment is then
   indistinguishable from a current-era broadcast (the legacy wire
   carries no era and no message id) and can neither be safely applied
   nor tombstoned. The detached route persists the parked entry and
   refuses APPLICATION; the typed post-legacy wires, which carry
   identity, keep the plain revert-and-retry.
1. **Receive while `Detached`** — `onRewardBudgetReceived`,
   `onCompensationBudgetReceived`, and the TYPED broadcast ingresses
   (`onRewardBroadcastV2Received`, `onRewardBroadcastV3Received`) —
   revert: no receipt is written, no pool, recycle, day or era state
   moves, nothing to unwind — **which makes typed retries INVISIBLE to
   the destination, so era finalization for typed-broadcast lanes gates
   on the SOURCE side**: a reverted V2/V3 broadcast exists only in the
   transport layer, a locally enumerable parked lane cannot list it, and
   a terminal that reads the empty lane releases the era while an
   addressed broadcast is still retryable. Finalization therefore
   requires the authenticated source-side send FREEZE with the gap-free
   contiguous receipt watermark (the same instrument the drained-lane
   promotion terminal uses) for every typed lane addressing the era —
   the destination cannot enumerate what it refused, so the source
   attests what was sent and the watermark proves what arrived. **The LEGACY `onRewardBroadcastReceived` is
   the exception that PARKS instead** (a persisted entry with local id
   and receipt stamp, application refused) — its wire carries no era and
   no message id, so a reverted receipt erases exactly the state the
   tombstone protocol keys on and makes the retry indistinguishable from
   a current-era broadcast, per the parked-lane rule below.

   **The broadcasts were missing from an earlier revision of this list**, which
   gated only the two token ingresses and called the lifecycle complete. They
   accept configured-messenger packets without checking the chain role at all, so
   a delayed broadcast executing while `Detached` reaches
   `_reserveMirrorCommitOnce` and `_applyKeeperEarmarkOnce` — **reserving
   recycled custody and installing day and era state** for an obligation that
   rows 3 and 11 make unreportable and unpriceable. The role transition unwinds
   none of it, so the effect is locked funds or a poisoned later era.

   **The LEGACY ingress was still missing after that correction**, which added
   only V2 and V3 — so a delayed kind-1 broadcast stayed callable and writes
   `knownGlobalLenderInterestNumeraire`, `knownGlobalBorrowerInterestNumeraire`,
   `dayPoolStamp`, `governorCommitArmedFromDay` and `knownGlobalSet`
   (`RewardReporterFacet.sol:399-462`), directly contradicting this list's own
   claim that no day state moves. Three ingresses, not two.

   They carry state rather than tokens, which is exactly why they were easy to
   miss and not a reason to treat them differently: the test is "what state can
   move", the same one the matrix's own scope note now states. Twice now that
   test has been stated and then applied to an incomplete set, which is why the
   list names all three selectors explicitly rather than describing a class. This is symmetric with row 7's ack,
   which already refuses.

   **Permanent promotion COORDINATES the messenger, or the transport
   epoch is unreachable by the very packets it exists for.** The satellite
   messenger rejects every broadcast when its own flag says canonical —
   `if (isCanonical) revert BroadcastOnCanonical()`
   (`VaipakamRewardMessenger.sol:1751-1755`) — BEFORE the facet could
   quarantine it; leaving the flag false instead preserves the whole
   mirror report/broadcast authorization surface on a chain that is no
   longer one. So the promotion ceremony flips the flag AND installs a
   **narrow legacy-quarantine route**: broadcasts are accepted
   post-promotion for APPLICATION only from the closed set of legacy
   source lanes certified at transition — while the **state-free
   TOMBSTONE leg accepts any TRANSPORT-AUTHENTIC broadcast, certified
   lane or not** (the any-authentic rule for tombstone legs, stated with
   the kind-8/9 route: a straggler from an omitted lane otherwise
   reverts at the messenger before it can be parked or tombstoned, its
   source-side implications charged forever) — authenticated exactly as
   before, and routed
   solely into the PARKED-MESSAGE lane (acceptance-or-tombstone, as the
   broadcast rule specifies — **and the TIER lane is NOT part of this
   quarantine, because its consumer keys on a DIFFERENT role**:
   `MSG_TYPE_TIER_UPDATED` / `MSG_TYPE_VERSION_BUMPED` revert once the
   messenger's canonical flag flips, yet fee resolution dispatches on
   the independent `isCanonicalVpfiChain` flag
   (`LibVPFIDiscount.sol:365-369`) and keeps reading `userTierCache` —
   so a reward-role promotion that quarantined the tier lane would
   starve the cache and silently strip users of valid fee discounts as
   entries age out. The tier-update ingress therefore gates on the
   VPFI-role flag — the SAME flag its consumer reads — so a
   reward-role ceremony leaves tier propagation untouched, and only a
   VPFI-canonical role transition (its own ceremony) ever moves that
   lane. An earlier phrasing here said
   "parked/transport-epoch machinery", and the transport epoch is
   packet-backed FUNDING that cannot digest a state-bearing broadcast)
   — never to the
   canonical report surface. Everything else still reverts
   `BroadcastOnCanonical`.

   **The BUYBACK REMITTANCE ingress joins the value-bearing-ingress
   gate.** `BuybackRemittanceReceiver.onCrossChainMessage →
   `absorbRemittance` transfers tokens to the Diamond and credits
   `baseBuybackBudget` with no reward-chain role check, and the
   buyback-intent commit functions can spend that budget without a
   canonical-role check — so an in-flight mirror-to-Base buyback packet
   executing after the destination detached or demoted credits (and can
   spend) funds on the retired canonical deployment, while the buyback
   transition section drains only the OUTGOING side. This ingress takes
   the same era-bound refusal/quarantine as the other token ingresses —
   **which requires a wire that can CARRY the instrument, and the
   current one cannot**: `remitBuyback` encodes only the destination
   token and the receiver forwards source chain, token, and amount, so
   the destination has neither an intended era nor an ordered sequence
   from which a contiguous watermark could prove the lane gap-free. The
   drain instrument therefore requires a VERSIONED buyback payload —
   intended era plus an authenticated per-lane monotonic sequence with
   an acked lifecycle — before this lane's source-freeze + watermark
   terminal is meaningful; until it ships, a post-transition arrival on
   the LEGACY buyback wire is indistinguishable from a send for the new
   binding and takes quarantine — **a SUCCESSFUL new ingress branch with
   specified custody, not a rejection and not a suppressed credit**. The
   current receiver transfers the tokens to the Diamond and then calls
   `absorbRemittance`: rejecting rolls the whole delivery back into the
   transport layer of a retired lane, while merely suppressing the
   budget credit leaves untracked tokens in shared custody — stranded
   or spendable by foreign outflows. The quarantine branch atomically
   moves the delivered tokens into the protected holder's PACKET-KEYED
   quarantine row (`keccak(sourceChainId, messageId)`) — **which requires
   carrying the authenticated transport ID through BOTH buyback seams,
   the same port change the reward-remittance stamp already mandates**:
   today `onCrossChainMessage` hands the receiver only source chain,
   sender, payload, and tokens, and the Diamond ingress
   `absorbRemittance(token, amount, sourceChainId)` forwards no id
   either (`BuybackRemittanceReceiver.sol:162-167`, `:20-24`), and a
   payload-hash fallback is UNSAFE because two valid remittances can
   carry identical token/amount contents — aliased quarantine rows, one
   delivery stranded or dispositioned twice. The `transportMessageId`
   is added to both interfaces (or, failing that, a per-source
   monotonic ingress sequence allocated at receipt), and the row
   records the packet identity, exiting ONLY through the
   recorded-disposition terminal: owner-dispositioned repatriation to the source, or a
   recorded release into the live budget if the binding proves live —
   each debiting the row atomically with its executed accounting. Never
   a plain credit. And the commit functions gain the canonical-role
   check the audit's what-state-can-move test demands — **which is half
   the gate: an order COMMITTED before the transition stays fillable
   through `IntentDispatchFacet.preInteraction`/`postInteraction`,
   whose buyback branch authenticates the LOP but reads no reward-chain
   role**, so a post-demotion fill still debits `baseBuybackReserved`
   and routes the received VPFI into the retired deployment's
   reward/keeper budgets, while expiry returns the remainder to the
   now-guarded budget. The ceremony therefore freezes the FILL HOOKS
   with the other buyback producers and terminalizes every pending Base
   buyback order — filled, cancelled, or expired, each with executed
   accounting, or moved to explicitly quarantined accounting — before
   the role flip.

   **The VPFI RETURN lane joins the receive inventory.**
   `VpfiReturnReceiver` forwards to `onRepatriationReturnReceived` /
   `onStrandedReturnReceived`, both `onlyCanonical` — so a mirror-side
   repatriation return or stranded return executed just before Base
   leaves `Canonical` but DELIVERED after the role change reverts, and
   after a permanent demotion reverts forever, with the mirror-side
   value already removed and the Base-side authorization or recovery
   gate still outstanding. Canonical exit therefore freezes new returns
   at the SOURCE (the mirror-side send paths) and proves this lane
   gap-free drained with the same source-freeze + contiguous-watermark
   terminal as every other lane — and the historical-return route it
   leaves behind is ROLE-AGNOSTIC, keyed by the issuing deployment
   exactly as the tombstone attestations already are, so a late return
   lands against the issuing deployment's outstanding gate rather than
   against whatever role the chain holds when CCIP finally executes.

   **UNSENT day outputs join the transition drain — reports, commitment
   reports, and compensation quotes accumulate locally and are routed by
   the CURRENT binding when finally sent.** `closeDay` reads the current
   `baseChainId` at call time and `sendCommitmentReport` validates only
   the current role before dispatching to the current messenger — so
   after A → Detached → B, a keeper submitting an old A-era day report
   sends it to B, authenticated as the currently configured mirror,
   corrupting B's denominators or funding A's obligations from B's
   accounting. The ceremony therefore **drains or tombstones every
   locally accumulated unsent output before rebinding** (sent while the
   old binding stands, or dispositioned) — **where "sent" means RECEIVED,
   proven by the same gap-free receipt watermark as every other lane,
   not a local sent-flag**: `sendCommitmentReport` sets its one-shot
   flag BEFORE dispatch (`RewardCommitmentFacet.sol:168-172`), and a
   delayed report a demoted destination rejects cannot be resent past
   that flag — locally "drained", actually lost, the old era stuck or
   finalized over the missing liability (chain reports share the shape
   via `chainReportSentAt`). The mirror→Base report lanes therefore
   join the source-freeze + receipt-watermark family: an output counts
   drained only when the destination's watermark covers it, and one the
   old destination can no longer accept is DISPOSITIONED (tombstoned as
   unservable), never counted sent. And the send paths gain the
   intended-era check on the OUTBOUND side: an output whose originating
   era is not the current binding's era is refused, exactly as inbound
   packets already are. **Which requires the stamp to EXIST and the
   inventory to HOLD STILL**: an output acquires its originating era at
   CREATION — the day at open, the accumulator at its first write —
   never at send time (current storage records only sent-flags, so an
   old unclosed day invoked after the rebind would be labelled with the
   NEW era by the very call that sends it); the output producers freeze
   for the ceremony exactly as the buyback producers do; and the drain's
   completion terminal is checked against a SNAPSHOT of open outputs
   taken at the freeze — a multi-transaction drain over a moving
   inventory misses whatever became ready after its slot was checked.

   **The BUYBACK lane joins the same transition gate.** The
   "what state can move" audit repeatedly found survivors by asking the
   question of an incomplete surface, and the buyback custody is
   another: a mirror can enter promotion with a nonzero `buybackBudget`
   (populated by `creditBuybackBudget`'s noncanonical branch), and
   `remitBuyback` carries no role guard and sends to the retained
   `s.baseChainId` — post-promotion that balance is stranded if the
   binding cleared, or still SENDABLE TO THE RETIRED BASE if it did
   not. The ceremony therefore drains, quarantines, or re-attributes
   the buyback budget with everything else, and `remitBuyback` gains
   the explicit role guard the audit's own test demands — **against a
   COMMITTED token universe, because the budget is a bare mapping with
   no enumerable index**: the ceremony commits the token set (from the
   allowlist's own configuration history, owner-attested with the same
   recorded-disposition terminal as the lane universe), each member
   drains to zero or takes its disposition, and a token surfacing
   outside the committed set takes a **BUYBACK-SPECIFIC straggler
   operation — not the repatriation lanes' path, which does not fit**:
   that path is a local tombstone plus a release against a REMOTE
   charged ledger, and a local `buybackBudget[token]` has neither a
   remote ledger nor anything a tombstone would move. The operation
   **atomically debits the budget entry and transfers the tokens into
   quarantine/recovery custody** (owner-disposable — repatriation or a
   recorded release), so the anticipated out-of-universe balance is
   recovered rather than stranded behind the new role guard. An
   uncommitted drain over a non-enumerable mapping is a completion
   claim nothing can check — the omitted balance strands the moment
   the role guard lands. **And a buyback ENTRY is reconciled before it is moved — the mapping
   is accounting over the historically shared balance, not proven
   custody**: a 100-token entry can be underbacked while 100 tokens
   owed to payroll remain, and either the drain or the straggler
   transfer would then move that other owner's tokens into recovery
   custody — the historical loss silently reassigned, slice 0's failure
   through the buyback door. Every entry passes the
   provenance/replacement/write-down reconciliation before drain,
   quarantine, or re-attribution, exactly as the other historical
   shared-balance liabilities do. **And the census is STABLE or it is not a
   census**: `creditBuybackBudget` stays callable while the promotion
   setters run, so token T can read zero at the check and be credited
   before the role flip — inside the committed set, outside the
   straggler operation's scope. Every buyback-budget producer FREEZES
   for the ceremony, and any credit landing after the census (a race
   the freeze missed, an unpaused path) VERSIONS the certification
   invalid — re-census before the flip, never a certified drain over a
   moved mapping.

   **A direct `setBaseChainId` REBIND (nonzero → nonzero) is PROHIBITED —
   every source-identity change goes through the Detached ceremony.** The
   setter (`RewardReporterFacet.sol:1249`) currently accepts A → B while the
   chain stays `Mirror`, which changes the authenticated funding source with
   NO era rotation: no retired era, no carry-forward, and the intended-era
   gate then either accepts delayed A-packets into B's live accounting
   (funding attributed to a source that never sent it) or refuses them
   permanently with their source reservations stuck. The era machinery keys
   on the source IDENTITY, so a rebind IS a role transition in everything
   but name — it gets the same ceremony: drain to `Detached`, retire the
   era with its carry-forward, rebind while detached, reattach to B under a
   fresh era. The setter enforces it (nonzero → nonzero reverts). **And
   "source identity" includes the DEPLOYMENT ADDRESS, not just the chain:**
   `setBaseRewardDeployment(A → B)` on the same Base chain currently
   accepts a nonzero rotation and updates only `rewardEraRotated` and the
   expected V3 deployment (`RewardReporterFacet.sol:1164-1185`) — no
   retired era, no carry-forward — so B's funding shares A's live
   accounting while delayed A-packets are refused against no matching
   retired balance. Same identity change, same ceremony — **and the setter rule keys on the
   RETAINED identity, not the live value, because `A → 0 → B` is otherwise
   a two-write bypass**: zero is a legitimate ingress-disable that keeps
   `rewardEraLastNonzero = A`, and the later `0 → B` write is not
   nonzero → nonzero while changing the authenticated identity exactly as
   a direct rebind would. So: **any write installing a nonzero identity
   DIFFERENT from the retained last-nonzero one requires `Detached`**,
   whatever the live value reads — for the deployment setter and the
   chain-id setter both. `A → 0 → A` (disable, re-enable, same identity)
   stays an ordinary operator action.

   **THIRD correction to the same list: the REPATRIATION instruction
   ingresses (kind-8/9) were still missing.** `RepatriationFacet.onlyMirror`
   is not a role check — it is `!isCanonicalRewardChain`
   (`RepatriationFacet.sol:400-402`), which a `Detached` chain passes — so a
   delayed instruction packet mutates repatriation state on a chain with no
   role, its later execution derives a destination from the now-zero
   `baseChainId`, and a permanent promotion afterwards makes every
   mirror-only execute / cancel-ack path unavailable while the old Base-side
   authorization stays charged indefinitely. So: these ingresses (and the
   execute/cancel exits) gate on the EXPLICIT role, refusing while
   `Detached` exactly as the broadcasts do — and because instructions that
   arrived BEFORE detachment can be pending across the transition, the role
   change itself must **drain, tombstone, or quarantine the pending
   repatriation set, which the instruction registry keeps enumerable** — the
   lifecycle rule the broadcasts' parked lane already follows.

   **And the registry needs a BACKFILL, because current storage cannot
   enumerate what is already pending.** `repatInstructionState` is a bare
   `mapping(bytes32 => uint8)` (`LibVaipakam.sol:6332`) with no key list — a
   registry installed only at the new ingress lets the transition certify an
   EMPTY set over a live pre-upgrade `PENDING` instruction, and permanent
   promotion then strands it exactly as described above. A counter is only as
   good as its opening balance, and a registry is only as good as its opening
   set. So, the same paused-initialization pattern as the era counters: the
   operator registers the pre-upgrade keys (each VERIFIED on-chain — the
   claimed key must read non-`INSTR_NONE`), and **completeness is proven
   against the CHARGED side of the pair, by AUTHENTICATED ATTESTATION —
   not by trusting the operator to have looked**. Local verification
   proves each SUBMITTED key exists; it cannot prove the operator
   submitted every remotely charged one, and an omitted pending key would
   pass promotion and strand its instruction and Base-side draw. So each
   charged chain sends, over the authenticated messenger lane, a
   **manifest attestation**: the enumerated set (or its Merkle root) of
   its charged, unresolved authorizations targeting this chain, with a
   completion watermark (charged-side block/sequence) marking the
   enumeration's end. The mirror verifies its registry against EVERY
   source chain's attestation — every attested key present, every
   registry key attested — **against a source-lane UNIVERSE committed
   before reconciliation begins**, because per-manifest authentication
   cannot prove a whole chain was not omitted: reconcile only chain A,
   promote, and chain B's charged authorization strands outside even the
   kind-8/9 route, whose APPLICATION leg accepts certified lanes only
   (its state-free tombstone leg takes any transport-authentic packet,
   per that route's own rule — so an omitted lane's instruction can
   still tombstone and release, and what the incomplete universe costs
   is application, not recovery). The universe is
   an **OWNER-COMMITTED lane enumeration, honestly labelled** — the
   messenger's live state cannot supply it: peers live in mappings,
   rebinding clears prior entries, and `backfillChannelPeerIndex` itself
   records that configured pairs are not discoverable on-chain and
   completeness is the operator's. So the commitment enumerates every
   current and historical lane the owner can establish, its completeness
   is an explicit OWNER ATTESTATION carrying a recorded loss disposition
   for any lane that cannot be verified (slice 0's family: who bears an
   unverifiable lane's loss is an owner decision, written down) — and a
   lane surfacing OUTSIDE the committed universe later follows the
   straggler path: local tombstone, charged-side release against its own
   ledger, never silent — **and the straggler path serves only FUTURE
   arrivals, so ALREADY-LANDED omissions get a registration path of
   their own**: a pre-upgrade kind-8/9 instruction from an omitted lane
   already sits as a `PENDING` key in the non-enumerable
   `repatInstructionState` mapping, no packet will ever surface to
   create its tombstone, and certification passes without it — leaving
   the mirror-only execute/cancel paths unreachable and the Base
   authorization charged forever. So a permissionless POST-PROMOTION
   registration exists permanently: present the instruction key, the
   contract verifies `repatInstructionState[key] == PENDING` by direct
   read (the state is on-chain and provable even though the mapping is
   not enumerable), and registration creates the role-agnostic
   triple-key tombstone whose charged-side release lands on the issuing
   deployment's own ledger — **VERSIONED, with the ceremony pinned to one
   version**: lane mutations are frozen for the ceremony's duration (or,
   equivalently, any registry change bumps the version and voids every
   attestation gathered under the old one), because a lane configured
   after the snapshot but before the role change can charge an
   authorization the snapshot never covered while the gate happily
   accepts the old set's attestations. The gate requires from every
   member of the PINNED version one of THREE terminals: a finalized
   manifest, an **explicit empty attestation** ("nothing charged, as of
   watermark W"), or — for a lane that can honestly produce neither
   remote-state assertion — the **recorded loss disposition itself, with
   its charged-side accounting executed** (the lane's unresolved
   authorizations written off on the owner's recorded authority,
   disclosed as such). Without the third terminal the disposition clause
   is unreachable: an unverifiable lane blocks the ceremony forever or
   gets falsely attested empty. (An omitted lane's straggler still
   reaches the TOMBSTONE leg — that leg accepts any transport-authentic
   packet per its own rule; certification gates APPLICATION only, and
   any earlier phrasing here reading otherwise is superseded.) Role
   changes gate on all of that
   received and reconciled, not on the operator's word that it would
   have matched. Any key that
   nevertheless surfaces later (outside the certified set) is **refused —
   tombstoned by default, with its Base-side authorization released through
   the recorded-disposition path**, never executed against a role-less or
   promoted chain.

   **And the release of a LATE tombstone runs on the CHARGED side, because
   the promoted chain can no longer send the acknowledgment.**
   `sendRepatriationCancelAck` is `onlyMirror` and routes to the CURRENT
   `baseChainId` (`RepatriationFacet.sol:834-856`) — after a permanent
   promotion the first gate fails and the second is zeroed or rebound, and
   the instruction key (`keccak(issuingBase, authId)`) retains no
   authenticated source chain to route by — **and persisting the chain
   BESIDE that key is not enough: it must be IN it.** Two Base chains can
   deploy `issuingBase` at one address (CREATE2 makes this ordinary) and
   independently allocate the same Base-local `authId`; the two-field key
   then collides, the second ingress no-ops against the first's state, and
   the attestation routes to whichever chain the surviving record stored —
   one authorization released against the wrong instruction, the other
   charged forever. The state, the registry, and the attestation all key on
   **`(sourceChainId, issuingBase, authId)`**, with backfilled entries
   taking the source component from the charged-side reconciliation that
   certified them.

   *Status (#3015, owner decision 2026-11-04):* the mirror's instruction
   state now keys on that triple, the source component being the chain the
   reward messenger authenticated, and the return and the acknowledgment go
   to that chain rather than to the current `baseChainId`. It reaches a chain
   only by fresh deploy, so no two-field record exists to backfill.

   **A collision that ALREADY happened under the old two-field key cannot
   be disambiguated by the new one, and the backfill must refuse to
   guess.** If two Base chains used the same `issuingBase` and `authId`,
   both charged ledgers claim the key but the mirror retained only
   whichever instruction arrived first (the second ingress no-oped) — and
   nothing on the mirror says WHICH. Backfilling both triple keys
   duplicates one instruction; picking either is an operator assertion
   about an authenticated fact. So ambiguous keys are a CERTIFICATION
   FAILURE, resolved by **TERMINAL-ONLY triple tombstones for EVERY
   authenticated candidate — the collision is an arbitrary-size SET, not
   a pair** (nothing bounds same-address-same-authId to two chains):
   each candidate triple key from each charged manifest is persisted
   directly as `TOMBSTONED`, carrying a collision marker binding ALL
   participating manifests to the single retired legacy row.** Persisting both is safe precisely because the state is
   terminal-born — the duplication hazard was execution and attribution,
   and a tombstone-born key can execute nothing — while persisting
   NEITHER (the earlier wording) made the release unreachable: the
   attestation gates on a persisted `TOMBSTONED` state, so each Base
   could never obtain its release and certification could never reach
   zero. Each charged authorization releases against its own candidate's
   attestation; the mirror-side instruction (whichever it was) is
   tombstoned with its funds handled through the pending
   recovery machinery, and certification requires ZERO ambiguous keys
   outstanding. Losing two authorizations to explicit release is
   recoverable; attributing one to the wrong chain is not. **A late kind-8/9 packet needs its own post-promotion route, because
   the broadcast route does not carry it and the attestation gate is
   unreachable without one.** The messenger rejects both instruction
   kinds when canonical, and the narrow legacy-quarantine route above is
   defined for broadcasts only — so a key first surfacing after
   promotion could never reach `TOMBSTONED` state, and the role-agnostic
   attestation (gated on exactly that state) could never fire: the Base
   draw stays charged forever, the disposition unreachable. The
   promotion ceremony therefore also installs a **kind-8/9 sibling of
   the legacy-quarantine route** — able to do exactly TWO
   things — persist the triple key and set it `TOMBSTONED` — **open to
   any TRANSPORT-AUTHENTIC packet (application elsewhere stays
   certified-lane-only; an earlier phrasing restricted this route to
   certified lanes, which rejects exactly the out-of-universe straggler
   whose charged-side release depends on reaching it)** —
   **IDEMPOTENT over terminals: a key already `EXECUTED` or already
   `TOMBSTONED` is a NO-OP, exactly as the live state machine treats it
   (`RepatriationFacet.sol:748-750`)** — a duplicate delivery of an
   instruction that executed just before promotion, its return still in
   flight, would otherwise overwrite `EXECUTED`, race the attestation to
   Base, release the pending authorization, and fail the already-sent
   return permanently. And **this
   tombstone-only leg accepts any TRANSPORT-AUTHENTIC packet, certified
   lane or not**: lane certification gates APPLICATION (anything that
   touches funding or state), but the straggler clause exists precisely
   because the certified universe can be incomplete, and a route that
   rejects out-of-universe packets rejects exactly the stragglers it
   promises to terminalize — the source authorization charged forever.
   Persisting a key and tombstoning it is safe for ANY packet the
   transport authenticates (it enables only the release attestation);
   the same openness applies to the broadcast quarantine route's
   tombstone leg. No
   execution, no custody movement, no state but the tombstone; it
   exists so the attestation can be sent and the charged side released.
   So: (a) source-chain persistence,
   split by WHEN the instruction arrived, because the two cases have
   different provable facts: **new ingresses persist the messenger's
   authenticated `sourceChainId` at arrival** — while for PRE-UPGRADE
   entries that moment has already passed and nothing on the mirror recorded
   it, so their binding comes **from the charged-side reconciliation
   itself**: each Base chain's certification enumerates ITS OWN charged
   authorizations, so every backfilled key inherits the source chain of the
   ledger that certified it, and a key no charged ledger claims fails
   certification outright. An operator-supplied source value is prohibited
   in both cases — an earlier revision said the backfill "persists the
   authenticated source chain (known at ingress and only at ingress)",
   which for historical entries required recovering after ingress a fact
   only ingress could authenticate, leaving exactly the spoofable
   operator-asserted slot this design refuses everywhere else; (b) the
   promotion gate requires every
   CERTIFIED instruction resolved — executed or cancel-acked — while the
   chain can still speak as a mirror, and **"observed drained" counts as
   resolved only behind an AUTHENTICATED SOURCE-SIDE SEND FREEZE with a
   sequence watermark**: a source can authorize a send after the
   destination's final readback and before the role-change transaction,
   and out-of-order delivery lands it after the retired era finalized —
   a drain-first implementation holding no quarantine state for it then
   strands the packet or reopens finalized accounting. The source
   attests "no further sends past sequence W", and the destination
   verifies **CONTIGUOUS receipt through W — a gap-free acknowledgement
   watermark, not a highest-received check**: CCIP executes out of
   order (`allowOutOfOrderExecution`), so W landing proves nothing about
   W−1, which can still be in flight and land against finalized
   accounting after a highest-received gate passed. Every sequence
   through W received, and only then is the lane drained; a lane
   whose source cannot attest the freeze takes the mandatory quarantine
   path instead; and (c) a key surfacing after
   promotion is tombstoned locally and its Base-side draw released **only
   on an AUTHENTICATED TOMBSTONE ATTESTATION** — an earlier revision let
   the Base-side recorded-disposition operation release on its own,
   "verified against the persisted source-chain record", but that record
   lives on the DESTINATION: the charged side would be releasing
   `chainRepatriationDebited` on an assertion it cannot read, and a
   mistaken or malicious disposition then leaves the delayed instruction
   executable while its backing authorization is gone — the same mirror
   surplus backing two draws, which is the double-spend the authenticated
   cancel-ack invariant exists to prevent. The existing ack cannot carry
   this (it is `onlyMirror` and routes to the CURRENT `baseChainId`), so
   the transition defines its role-agnostic sibling: a **tombstone
   attestation** message, sendable regardless of the chain's current role,
   gated ONLY on the persisted instruction state being `TOMBSTONED`, and
   routed to the instruction's PERSISTED source chain **AND issuing
   DEPLOYMENT — the chain id alone is not a route**: after a same-chain
   A → B deployment rebind, the chain's configured return receiver
   forwards to one diamond, and the acknowledgment consumer rejects
   unless `issuingBase == address(this)` — an attestation for A landing
   at B reverts and A's authorization stays charged forever. The
   attestation targets the historical return endpoint persisted at
   ingress (the triple key already carries `issuingBase`), or the
   chain's receiver dispatches authentically by `issuingBase`. The charged side consumes it exactly as it
   consumes a cancel-ack — same authentication, same one-shot release —
   and the recorded-disposition operation on Base is thereby reduced to
   bookkeeping AFTER the attested release, never a release lever of its
   own. No attestation, no release: a straggler that cannot yet attest
   stays charged, which is the safe side of the ledger. Three times
   the "what state can move" test found a survivor; the matrix row for
   repatriation now cites this item rather than assuming token-lessness
   means harmlessness.
2. **Transport** — a reverted CCIP inbound is a failed message, **manually
   re-executable once the condition clears**. That is the property that makes
   refusal safe here and is why it is chosen over quarantine: the packet is not
   lost, it is parked in the transport layer where it already has a retry story.
3. **Reattachment** — the operator re-executes the parked messages after the
   role is set, and they are routed to **the era they were ADDRESSED to**, not
   to the fresh one. An earlier revision said they "arrive as ordinary ingresses
   against the fresh post-transition ledger" — which the intended-era gate then
   rejects, since every effective role change creates a new era. **The packet
   would be refused on retry exactly as it was on arrival**, leaving its funds
   and its source reservation stuck permanently.

   ⚠️ **And the parked lane must CLOSE before that era terminalizes.** The
   broadcasts install day and era state and reserve obligations, so a retry
   arriving after the liability counter hit zero and the surplus was released
   would **create an unfunded liability in a finalized era** — contradicting the
   terminal proof's own premise that a retired era admits no new obligations.
   So the era's terminalization requires the parked lane drained and closed as
   part of its all-obligations condition, or retries are held in a
   **non-finalized transport epoch** that terminalization does not depend on.

   ⚠️ **And "the era it was ADDRESSED to" is a recoverable fact only for
   lanes whose wire or parked entry carries identity — the d2 token
   remittance carries NEITHER.** Its payload is `(dayIds, total, remitId,
   remitter)` with no era, and the reverting first receipt writes no
   destination-side stamp, so once reattachment opens a fresh era the
   intended-era gate rejects the retry exactly as it rejected the arrival —
   tokens and source reservation stuck, with the permanently open recovery
   epoch scoped to legacy packets, not to this. The only sound rule is that
   the situation NEVER ARISES: **every detachment — temporary or permanent —
   requires the d2 lane drained FIRST**, the authenticated source-side send
   freeze plus the pinned reservation/sequence watermark the cutover gate
   already mandates, run before the role leaves its bound state. A drained,
   frozen lane has nothing in flight, so a d2 arrival while `Detached` is
   transport-impossible and the revert rule is safe; the
   addressed-era routing below is for the lanes that CAN carry or park
   identity.

   So a re-executed packet is credited through the **retired era's own
   reconciliation** (its funding belongs to that era's obligations, which is
   where the claims it was sent to fund also live), or the design defines a
   transport epoch that survives a temporary detachment. The first is
   consistent with the era mechanism already in place.

   ⚠️ **EXCEPT the legacy kind-2 broadcast, which cannot be routed by era at
   all**: its wire carries no era field, the cross-chain callback exposes only
   source chain, sender, payload and tokens — not the transport message id —
   and a revert leaves no destination-side stamp. After reattachment the
   application cannot distinguish the refused old-era packet from an identical
   broadcast addressed to the fresh era. So legacy broadcasts take the
   **PARKED-MESSAGE lane** (apply only if the intended-era gate accepts
   against the LIVE era; tombstone with recorded disposition once no
   acceptable era can exist) — NOT the transport epoch, which an earlier
   revision of this sentence named: that epoch is packet-backed FUNDING
   and cannot digest a broadcast's day/era state, and routing one there
   just strands state-bearing data in machinery with no application
   semantics. The parked lane needs no era recovery either — acceptance
   by the live gate IS the authentication — rather than
   pretending a routing rule can run on information the frame does not carry.
4. **The role transition itself** therefore has no receipt-level mutations to
   reverse — the property that makes rows 8–10 sound rather than merely
   convenient.

Quarantine is rejected **for TEMPORARY detachment** — there, refusal costs
nothing because the condition ends and the transport retries. **For a PERMANENT
role change the precedence above governs instead**: the condition never ends, so
refusal strands, and the legacy lane's quarantine into the non-finalized
transport epoch is mandatory. An earlier revision of this conclusion rejected
quarantine without the qualifier, contradicting the permanent-transition rules
and instructing exactly the promote-and-strand they forbid. The cost argument
stands where it applies: for a lane that will retry on its own, a parallel
state with an unwind path buys nothing.

This subsection exists because the matrix looked exhaustive and was not. Any
future addition to it should start from "what state can move", not "who reads the
flag".

### Closure 2 — the legacy paths. The ledger measures the wrong noun.

The per-path patch would be: make each legacy spend site also increment
`rewardBudgetArmedFreshPaid`. **That is incoherent, and worth saying plainly
so it is not attempted.** Legacy spend is not armed fresh — the counter's own
name and definition say so — and a pre-`D*` payout has no armed commitment to
retire. Patching it in would corrupt the counter's meaning to paper over a
mismatch one level down.

**The actual defect is a noun mismatch.** The ledger tracks a VINTAGE
(`armed fresh received − armed fresh paid`) while the thing it protects — the
Diamond's VPFI balance backing reward payouts — is vintage-BLIND. Legacy and
armed spend the same tokens. So a legacy payout drains backing the armed
bound has already counted as available, and the bound reports itself
satisfied. No amount of per-path bookkeeping fixes a bound that is measuring
a different quantity from the one at risk.

**Root fix: charge the ledger by what MOVES, at the chokepoints where it
moves, regardless of vintage.** The chokepoints already exist and are
narrow — this is the finding that makes the root fix practical:

| Outflow | Chokepoint | Charge what |
| --- | --- | --- |
| value to a claimant | `RewardClaimFacet._deliverReward` (**exactly 1 caller**) | the **fresh** component, passed in explicitly — NOT `paid` — and **rejected if it exceeds the remaining delivered balance, BEFORE the transfer** |
| value to the recycle bucket (forfeit / expiry) | a reward-specific operation, bounded and charging in one call. Generic `credit` accepts **ONLY a closed allowlist** of proven non-reward inflows (`NotificationFee`, `FullTariff`, `SpendGatedPerk`) and rejects every other source, present or future | the fresh component — the allowlist is what makes it non-bypassable |

**The chokepoint must ENFORCE, not merely record.** An earlier revision of this
section described charging the ledger at `_deliverReward` and stopped there,
which records the right quantity and bounds nothing. The reason it bounds
nothing is structural: `_processEntry` computes the pre-`D*` legacy slice
*before* `_walkShareOfPoolDays`, and only that armed-day walk consults
`deliveredFreshBound` (`LibInteractionRewards.sol:1575`, `:1621`). So with 100
delivered and 50 tokens of unrelated Diamond custody, a 150-fresh legacy-only
claim reaches `_deliverReward`, transfers all 150, and leaves `paid > received`
as an after-the-fact observation of an over-draw that already happened.

Charging is what makes the quantity right; **rejecting before the transfer** is
what makes it a bound. Both, at the same point.

**Two further corrections to an earlier revision of this table, both of which
would have broken live accounting if built as written.**

**1. `paid` is the wrong operand — it double-charges the recycled component.**
The earlier text said `paid` "is the TOTAL the claim disburses … charging there
is charging by what actually left". The total is right; the *ledger* is not
vintage-blind about who funded it. `RewardClaimFacet` sets `paid = pending`
where `pending = freshPending + paidRecycled`, and then separately debits the
recycled half with `LibVpfiRecycle.consume(paidRecycled)` (`:404-419`). The
recycled half is backed by the bucket, not by delivered reward funding.

So on an armed mirror with locally bucket-backed rewards, a 5-fresh/5-recycled
claim charges **10** against a bound that only ever received 5 — exhausting it
and blocking later fresh claims that are genuinely funded. Rebasing `received`
onto VPFI-delivered-for-rewards does not supply a matching credit for locally
recycled value, and nothing else does either. **The chokepoint must take the
fresh component as its own argument.**

That costs the table one line of its elegance and none of its substance: the
fresh component is computed at the chokepoint's single caller, so it is still
one place, still impossible for a future path to forget, still a consequence of
spending rather than a declaration about it.

**2. `LibVpfiRecycle.credit` / `releaseCommitment` are not reward-outflow
chokepoints at all**, and naming them was a category error rather than a
detail:

- `credit` is the programme's **inflow** chokepoint. It is called for
  `NotificationFee` (`LibNotificationFee.sol:161`), `FullTariff`
  (`LibFeeEntitlement.sol:202`) and `SpendGatedPerk` (`PerkFacet.sol:238`) —
  every one of them VPFI arriving from a user and *increasing* the bucket.
  Charging a paid ledger there would consume delivered reward allowance every
  time somebody bought a perk.
- `releaseCommitment` moves **no tokens** — it decrements `outstandingCommitRecycled`,
  bumps two cumulatives and emits. It also serves `RemitClampResidual`. Charging
  a bookkeeping-only release against a payout bound would brick valid claims.

And filtering by `RecycleSource` inside those functions would destroy the exact
property the root fix is for: once the charge is conditional on a source tag, a
future path *can* forget, by arriving with a tag the filter does not list.

**"Or an explicit fresh amount handed in at each caller" was the same mistake by
another door**, and an earlier revision offered it as an equal alternative — in
the prose AND in the table above, which is how it survived the first correction.
It is now gone from both, because an implementer follows the table. The
expiry and forfeit paths call the generic `LibVpfiRecycle.credit` from separate
sites; leaving that entry open to reward sources means a future reward terminal
can still credit the bucket while omitting or misstating the adjacent ledger
charge. That is convention, not structure — the very thing this section claims
two paragraphs later to have eliminated.

**The reward-specific operation only closes the hole if reward absorption CANNOT
bypass it — and "reject the reward sources" is not that.** An earlier revision
said exactly that, which is a **denylist of known tags**, two paragraphs after
explaining that a denylist of tags is defeated by a future path arriving under a
tag it does not list. The same argument, applied inconsistently to the fix for
the argument.

**The reward operation REJECTS before it credits, exactly like the claim
chokepoint.** An earlier revision specified only that it charges the fresh
component before crediting the bucket — which is a ledger entry presented as a
bound for the third time in this document. The two current sweep callers happen
to carry their own bounds, but the whole point of a non-bypassable operation is
that a *future* reward terminal is forced through it; such a caller could submit
more than `received − paid`, convert unrelated Diamond VPFI into recycled
backing, and leave the ledger overdrawn with the bucket credit already made.

So: **reject against remaining delivered headroom, atomically with the credit.**
Same rule as `_deliverReward` and the transports — bound first, charge second,
one call.

**Generic `credit` must fail CLOSED: it accepts only an explicit, closed set of
proven non-reward inflows** — today `NotificationFee`, `FullTariff`,
`SpendGatedPerk` — and rejects everything else, including any source added
later. **And "allowed" means an allowed OPERATION, not an allowed tag on the
generic entry point**: per the provenance rule, each allowlisted class is
reachable only through its own dedicated, delta-checked operation that
derives the tag from the ingress or attribution transfer it verified — the
generic caller-selected-enum interface is not a usable route to any of
them, or an allowed tag passed by a future path publishes recycled backing
without the delivered-headroom charge, the compile-and-forget failure
through the front door. A new absorption class then cannot
compile-and-forget its way into the
bucket; it must either gain its own provenance-verifying operation from someone
who has argued it
is not reward value, or go through the reward operation that charges `paid` in
the same call.

That is the difference between "we blocked the ones we know about" and "nothing
gets through unless it was proven safe", and only the second survives a future
contributor who has never read this note.

Then the repository's own "make the check BE the operation" pattern holds: today
"spent" is whatever each path *remembered to declare*; afterwards it is a
consequence of *spending*. A future path that forgets to record cannot exist,
because recording is not a separate step it could omit — and, crucially, because
the step it would have to omit is the only one that works.

**Scope honesty.** This is a redefinition of a live ledger, not a patch, and it
carries what redefinitions carry. Two details an earlier revision got wrong,
both of which would have removed working machinery:

**Only THREE of the five paid-side writers are spends.** Those three move into
the chokepoints, each handing in its fresh component rather than its total:
`InteractionRewardsFacet:129`, `RewardHorizonSweepFacet:238`, and
`LibInteractionRewards:1825`. The other two are **administrative state
transitions, not outflows**, and must be retained and redefined in place:

- `RewardReporterFacet:1287-1289` — the role-change assignment
  (`if (paid < received) paid = received`). Delete it and an old delivered
  residual becomes reusable after a mirror role transition and reattachment.
- `RewardReporterFacet:1397` — `seedArmedFreshPaid`. Delete it and a migrated
  deployment has no way to initialize, which is the very migration answer the
  next clause asks for.

**`received` broadens across VINTAGES, not across token deliveries.** The
re-base is onto reward value regardless of vintage — legacy and armed alike —
while still counting **only the authenticated fresh component**.

**Every received-side WRITER gets its rule stated here, not inventoried.** An
earlier revision listed the sites and said their meanings "belong in the
specification", which is a promise rather than a specification. The rules:

| Writer | Today (armed-vintage) | **After the re-base (vintage-blind, fresh-only)** |
| --- | --- | --- |
| ordinary remittance ingress (`RewardRemittanceFacet.sol:900-905`) | credits `received` with the armed-scoped amount; the rest lands in `rewardBudgetFreshUncounted` | credits **the authenticated FRESH component of the delivery, any vintage**. `uncounted` keeps only what is not authenticated fresh — never the recycled share, which the bucket already holds |
| compensation credit | credits `received` when a compensation is dispatched | **same rule, same test**: fresh component only. A compensation delivering recycled value credits nothing here |
| provisional confirmation (`:1273-1279`) | moves an amount from `uncounted` into `received` on confirmation | moves **only the fresh component**, and only once. Left on the vintage rule it promotes recycled-backed value into fresh headroom that no delivery backs — headroom manufactured by a bookkeeping step |
| demotion / unwind (`:1397-1425`) | moves an amount back from `received` to `uncounted` | must remove **exactly what confirmation added**, by the same fresh-only rule. Left on the vintage rule it removes less than was added, and the difference is permanent false headroom |

**In-flight OLD-WIRE packets are a cutover problem, and the rule above cannot be
applied to them.** Legacy and d2 wires carry no component split — the live
ingress deliberately supplies `freshShare = 0` and puts the whole mixed delivery
into `uncounted`, because the receiver has nothing to compute a split from. So
"credits the authenticated fresh component, any vintage" is unimplementable for
those packets, and both fallbacks are wrong: promoting the whole amount
manufactures recycled-backed headroom, while leaving it in `uncounted`
permanently strands genuine fresh funding that arrives after the paused
bootstrap has already reconciled everything present.

**The cutover DRAINS AND REJECTS. That is the choice, not a preference**, and an
earlier revision said the choice belonged in the design and then left two
implementations standing with a "prefer" between them — which preserves exactly
the ambiguity it claims to resolve, since the two need different gates and
different authentication rules.

**Mandated: hold consumers frozen until every in-flight d2 remittance has landed
and been reconciled.** The gate is per lane, read back per source chain —
**and the readback alone is RACY until the SOURCE stops sending**:
`RewardRemittanceFacet.remitRewardBudget` stays independently callable on
Base, so a reservation created after the destination's last readback but
before d2 is permanently rejected arrives post-cutover and strands its
VPFI, and the permanently open recovery epoch is scoped to LEGACY packets,
not to sends the ceremony raced. The gate therefore requires the same
instrument as every other lane's drain: an **authenticated source-side
send FREEZE plus a pinned reservation/sequence watermark** — the source
attests it has stopped and what it sent; the watermark proves everything
attested has landed; only then can the per-lane gate pass.

⚠️ **The ordinary Diamond pause cannot be that freeze, and an earlier revision
said "hold the pause".** Both token ingresses are `whenNotPaused`
(`RewardRemittanceFacet.sol:846-855`, `:1039-1053`), so pausing makes every
arriving packet **revert before it can land** — the ceremony would block the very
deliveries it is waiting for and could never reach its own gate. Unpausing
instead exposes claims and sweeps while the old-wire accounting is unreconciled.

So the cutover needs a **migration mode**: a state in which the reward
CONSUMERS — claim, expiry sweep, forfeit sweep, the transports — are refused,
while the receive ingresses alone remain executable. Whether that is a dedicated
flag or a `whenNotPaused` exemption on the two ingresses is an implementation
choice; what is not optional is that the freeze blocks consumers **without**
blocking the packets being drained.

**If the dedicated-flag route is taken, the flag must participate in the EXPIRY
predicates too** — blocking the entry points is not enough. `sweepExpiredEntry`
and `_entryExecutableNow` consult `LibPausable.paused()` directly
(`LibInteractionRewards.sol:3253`, `:3751`), so a migration flag they do not
read leaves entries executable to the horizon machinery, and the accumulator
credits the interval since its previous observation once the mode clears. An
entry near its threshold then **expires immediately after a short cutover,
during which its owner could not have claimed** — value destroyed by the
ceremony rather than by the clock.

So the flag enters both predicates, **and the observation boundary is stamped
when the mode is entered and reset when it clears**, so the frozen interval is
never credited. A `whenNotPaused`-exemption implementation gets this for free,
which is a real argument for it. A single global pause cannot express that,
which is the reason this needs stating rather than being left to the ceremony.

⚠️ **"Settled or EXPIRED" is not a terminal, and an earlier revision used it as
one.** Application-level expiry says the reservation lapsed; it says nothing about
the transport, and the very next paragraph establishes that CCIP will still
execute an aged message. `LibVaipakam.sol:5807-5813` makes the same distinction
for release — it requires a never-will-execute terminal, not ordinary expiry. So
permanently rejecting d2 on an expiry-based gate strands its VPFI exactly as the
legacy case does.

The gate is therefore **acknowledgement or observed delivery**, or positive
evidence that the transport message can never execute — never expiry.

⚠️ **That gate CANNOT cover pre-d2 legacy packets, and an earlier revision said
it could.** `RewardRemittanceReceiver` states it outright: a legacy delivery
carries no `remitId`/`remitter`, "the Diamond records no receipt and no ack
flows (Base holds no reservation for pre-d2 sends)". So every visible
reservation can be settled while an unobservable legacy CCIP packet is still in
flight — and a permanent rejection after unpause then **strands that delivery
and its VPFI**, which is the outcome the cutover exists to prevent.

Legacy therefore needs the recovery path d2 does not — and an earlier revision
specified it in two ways that do not work:

⚠️ **There is no CCIP message lifetime to bound the window with.** The vendored
v1.6 `OffRamp` defines `permissionLessExecutionThresholdSeconds` as a MINIMUM
age *after which manual execution becomes permitted* — "manual execution is fine
… if the commit report is just too old" — and committed roots are retained with
no automatic maximum-age rejection. So an aged message becomes **more**
executable, not less. A deadline "chosen from CCIP's own maximum lifetime" was
resting on a bound that does not exist, and closing the window on that basis
would strand exactly the packets it was meant to rescue.

⚠️ **And the one-shot importer is already spent.** An upgraded mirror must use
the received-side importer to bootstrap its counters before claims resume, so by
the time a delayed pre-d2 packet lands, the guard is consumed. Moving when
finalization happens does not un-consume it.

**So: a migration EPOCH, not a one-shot call.** The received-side reconciler
accepts authenticated entries — the bootstrap first, then any legacy packet that
arrives. Finalization is available **only where an actual observed terminal
exists**, which for the pre-d2 legacy lane it does not (see below), so **for
that lane the epoch does not close.** An earlier revision of this paragraph said
"until a single explicit finalization" without the qualification, which lets an
implementer finalize after bootstrap and permanently strand a later-executed
packet. Claims may resume before finalization; the
reconciler is ADMIN-only and paused-gated per entry, so the window it leaves open
is authorization-bounded rather than time-bounded.

**Closing it needs a protocol-owned bound, because the transport has none — and
for LEGACY that bound does not exist today.** An earlier revision proposed
finalizing on "every source chain's legacy sequence acknowledged". There is no
such sequence: the legacy payload carries no `remitId` or `remitter`, records no
receipt and flows no ack (`RewardRemittanceReceiver.sol:230-232`), so there is
nothing to read back. Nor can a barrier message stand in for one —
`CcipMessenger._buildMessage` sets `allowOutOfOrderExecution: true`
(`:686-711`), so a later message arriving proves nothing about earlier ones.

Building one would mean a **protocol-owned sequence**: a counter each legacy
arrival advances, an ordering guarantee, and a closure rule covering packets
**already in flight** — which is the part no new mechanism can retrofit, because
those packets were sent without it.

**So the honest position, stated as the design's answer rather than as a
caveat: for the legacy lane the epoch STAYS OPEN.** It is ADMIN-gated and
paused per entry, so what it costs is an administrative surface that never
formally closes. That is strictly better than a finalization which can occur
while an executable delivery is still in flight, which is what any deadline or
synthesised terminal would give. And no out-of-band belief changes that: an earlier revision let the
operator close a lane "on evidence" they had established off-chain, which
is a finalization without an observed terminal — exactly what the
open-epoch contract forbids, because a still-executable packet delivered
after such a closing is permanently unclassifiable and its VPFI strands.
The legacy epoch stays open, without exception; what an operator's
off-chain confidence buys is the decision to stop watching, never a state
transition.

**The reconciliation is ATOMIC over BOTH shares, not just the fresh one.** A
pre-d2 delivery passes both component shares as zero, so `onRewardBudgetReceived`
puts the **entire** amount into `rewardBudgetFreshUncounted` and credits no
relocated recycle custody. Sending only the authenticated fresh portion through
the importer would then leave the recycled portion outside `recycleBucket` and
stale mixed value sitting in `uncounted` — so a later recycled claim either fails
or consumes unrelated bucket backing.

One reconciliation entry, three effects, all or nothing:

0. **assert the CUMULATIVE FRESH and CUMULATIVE RECYCLED totals separately,
   each against the authenticated component on the packet evidence** —
   `alreadyFresh[h] + freshShare <= authenticatedFresh[h]` and
   `alreadyRecycled[h] + recycledShare <= authenticatedRecycled[h]`, **AND the
   cumulative sum bound against `oldWireAmount[h]` retained alongside them.**

   **`oldWireAmount[h]` is the destination-observed `actualReceived`, NEVER the
   payload's declared total**, and the authenticated component caps are scaled to
   that same basis. `RewardRemittanceReceiver` already books only what landed and
   explicitly scales the components to it (`:290-345`). Take the declared wire
   value instead and a 10-token payload that lands 9 permits classification up to
   10 — so once another packet has arrived, **the final unit is taken from that
   later packet and credited to the first.** The bound has to be denominated in
   the same quantity the ledger it guards was credited with

   An earlier revision said the sum bound "follows from" the component bounds. It
   does not, unless `authenticatedFresh + authenticatedRecycled <= oldWireAmount`
   is itself enforced — and old-wire packets carry no split, so those figures come
   from the operator's reconstruction. A mistaken 6-fresh/6-recycled
   authentication for a 10-token delivery passes both component checks, and with
   another packet having replenished the global `uncounted` balance it removes and
   credits **12** against a 10-token packet. Three bounds, not two.

   **A cumulative TOTAL alone cannot catch a wrong SPLIT**, and an earlier
   revision tracked only the total. For a packet authenticated as 4 fresh + 6
   recycled, an entry of 6 fresh + 4 recycled sums to 10, passes the total bound,
   **exhausts the hash**, and permanently publishes 2 of false fresh headroom
   while leaving the recycle bucket 2 short — with no follow-up entry able to
   reverse either mutation. Binding each component to the authenticated figure
   rejects that entry at submission instead of discovering it afterwards.

   ⚠️ **This catches disagreement with the reconstruction, NOT an error IN it.**
   The caps are themselves the operator's reconstruction, since old-wire packets
   carry no split — so a 10-token packet whose real composition is 4 fresh / 6
   recycled but is reconstructed as 6/4 accepts a 6/4 entry against its own
   caps, exhausts the packet, and still publishes 2 of false fresh headroom.
   Separate counters cannot detect a consistent mistake.

   So the epoch carries a **bounded RECLASSIFICATION operation** — ADMIN-only,
   paused, packet-hash-bound, moving value between the fresh and recycled
   attributions of an already-classified packet without changing its total, and
   itself replay-guarded — **and bounded by the still-UNSPENT source
   attribution.** Moving attribution cannot move custody that has already left:
   if a reconstructed 6-fresh/4-recycled packet has already paid all 6 fresh and
   is then corrected to 4/6, crediting 2 to the recycle bucket claims backing
   that is gone. Pausing the correction call does not help, since the epoch
   deliberately allows claims to resume before it closes.

   So the operation may reclassify at most what remains unspent on the source
   side; beyond that it requires **replacement funding ONLY where no
   authenticated destination ledger inherits the debit** (the boundary
   stated with the historical-debit rule below: the spent 6/4→4/6
   correction moves its two-unit debit into recycled-consumed accounting
   with `paid` reducing alongside — custody conserved, no replacement —
   and demanding capital there blocks a valid correction), or another
   custody-preserving recovery, rather than a bookkeeping move.

   **And it must state what happens to the HISTORICAL DEBIT, not only the
   custody.** Take the 6-fresh/4-recycled packet that already paid all six fresh
   and is corrected to 4/6: moving 2 out of `received` while leaving `paid = 6`
   opens a **two-unit deficit that swallows the next genuine fresh delivery**,
   while leaving `received` untouched simply preserves the wrong split. Neither
   is acceptable, and the correction is under-specified until it says which.

   The rule: it adjusts `received`, `paid` **and** the recycled-consumed
   attribution **atomically and consistently**, so the post-correction ledger is
   exactly what it would have been had the packet been classified correctly at
   ingress — with replacement funding covering only a spent debit that **no
   authenticated destination ledger inherits** (the worked 6/4→4/6 case
   inherits its two-unit debit into recycled-consumed with `paid`
   reducing alongside — custody conserved, no capital required; an
   unconditional replacement demand here blocked that valid correction).
   Anything less relabels history without reconciling it.

   **"Replacement funding" means an atomic custody transfer, and saying the
   words is not enough.** Without naming an ingress an implementation can treat
   unrelated VPFI already sitting in the shared Diamond as the replacement and
   credit the destination attribution while adding no custody at all —
   reproducing the solvency defect the bound exists to prevent, through the
   remedy for it. So the correction **atomically transfers the exact shortfall
   with a verified balance delta**, or **atomically debits a separately tracked
   recovery position**, before crediting the destination. New money or an
   identified source; never the ambient balance. Without the
   reclassification at all the reconstruction is unfalsifiable and its first
   error permanent — but an unbounded one converts a labelling error into a
   solvency one. (Deriving the caps from independently provable
   source evidence would be better and is not available: that evidence is what
   the legacy wire does not carry, which is the root of this whole section.) —
   the CUMULATIVE total, not this submission alone. An earlier revision bounded
   only the current entry, which the correction permitting follow-up entries then
   made exploitable: for a 10-token packet, submissions of 6 and 6 each pass a
   bare `6 <= 10`, and with another packet having replenished the global
   `uncounted` balance the second succeeds — classifying 12 against a 10-token
   delivery. The invariant the slice claims is only enforced if the algorithm
   carries it — checked BEFORE any
   of the three mutations, so a malformed or mistaken entry reverts whole rather
   than half-applying.

   **An earlier revision asserted `freshShare + recycledShare == the amount
   removed`, which became tautological the moment step 1 was corrected to remove
   exactly that sum — `x == x`, checking nothing.** Without a bound to the
   entry's OWN packet, an entry for a 10-token packet can classify and remove 20,
   silently consuming a later packet's contribution to the global `uncounted`
   balance. The nonce stops the same entry being applied twice; only this bound
   stops one entry consuming another packet's value, and the two are not
   substitutes;
1. **remove `freshShare + recycledShare` from `uncounted`** — NOT the full
   old-wire amount. An earlier revision required both the equality AND removal
   of the whole amount, which makes a legitimately rounded entry impossible: the
   dust left by component scaling has to go somewhere, and the operator's only
   options were to revert or to falsely assign it to fresh or recycled value.
   **Any `oldWireAmount − removed` residual STAYS in `uncounted`**, which is the
   fourth disposition the rule was missing — unclassified value sitting where
   unclassified value belongs, rather than being distributed into a ledger it
   does not belong to;
2. **credit only its authenticated fresh share to `received`**;
3. **credit its authenticated recycled share as relocated custody** into
   `recycleBucket`.

**Every entry also carries a REPLAY GUARD.** The epoch stays open indefinitely
and each entry debits a **global** `rewardBudgetFreshUncounted` aggregate, so an
ordinary operator retry of an already-applied entry consumes a LATER packet's
equal-sized uncounted balance while re-crediting the first packet's split.
Conservation still passes — the sums are internally consistent — and recycled
custody is silently reclassified as fresh headroom, or the reverse. A check that
validates each entry in isolation cannot see this.

So each entry carries a **canonical packet hash — the INGRESS STAMP
(`keccak(sourceChainId, messageId)`) for post-upgrade arrivals, or an
on-chain-verifiable inclusion proof; never an operator-supplied
transaction/log tuple** — with the `oldWireAmount` bound and the
classified totals keyed to that hash. (This sentence said "source chain
plus transaction/log identity" for one round after the historical-identity
rule below rejected exactly that: for anything unstamped, the contract
cannot detect two encodings of one arrival, and each encoding would carry
its own `oldWireAmount` allowance against the global `uncounted`
aggregate. Unstamped historical inventory has NO per-packet entries — the
snapshot-keyed aggregate envelope is its only vehicle.)

**Split by WHO stamps it — and only the INGRESS actually stamps.**
HISTORICAL unstamped inventory does NOT get per-packet identities at all:
an operator-supplied transaction/log hash is only off-chain-verifiable,
and the contract cannot tell one arrival honestly encoded from the same
arrival encoded twice — two hashes, two `oldWireAmount` caps, and the
duplicate classifies a later packet's `uncounted` custody, which is the
exact failure the operator-identity rejection below already names. So
history stays in the **bounded aggregate scheme** (the snapshot-keyed
envelope, netted and conservation-bound), and a per-packet HISTORICAL
entry exists only where an **on-chain-verifiable inclusion proof**
establishes the packet's identity — not operator assertion with off-chain
homework. But a POST-UPGRADE legacy arrival is
stamped by the INGRESS itself, on-chain, where transaction hashes are
unreadable and the payload cannot distinguish its own twins: two
legitimate remittances from one chain can carry identical day arrays,
totals and token amounts (the legacy wire has no `remitId`,
`RewardRemittanceReceiver.sol:221-232`), so hashing the visible tuple
ALIASES them — colliding `oldWireAmount`, classification totals and
transport-batch balances, stranding the second delivery or breaking
per-packet conservation. The ingress therefore takes uniqueness from the
layer that already has it: **the CCIP message id — which requires an
explicit PORT change, stated here so nobody discovers it at
implementation time**. `_ccipReceive` has `message.messageId`, but the
provider-agnostic port (`ICrossChainMessenger.onCrossChainMessage`)
forwards only source chain, sender, payload and tokens, and today the id
is merely emitted after the handler returns — the handler cannot read
it. The port therefore gains a `transportMessageId` parameter (adapter
and every recipient upgraded together — one interface version, five
receivers, all in this repo), zero for a transport that has none, in
which case the ingress falls back to the monotonic per-source counter.
**And the id crosses the SECOND seam too — the receiver-to-Diamond
ingress — because the ledger that enforces the packet cap lives in the
Diamond, not the receiver.** `RewardRemittanceReceiver` calling
`IRewardBudgetIngress.onRewardBudgetReceived` with no id field leaves
the `uncounted` accounting stamping nothing: reconciliation would then
accept a later operator-supplied hash at exactly the ledger the stamp
exists to protect. The ingress interface gains the same
`transportMessageId` parameter in the same upgrade batch, the DIAMOND
stores the stamp with the packet's `uncounted` entry, and every
reconciliation entry verifies against that stored stamp — never an
operator-supplied hash.
The stamp is `keccak(sourceChainId, messageId)`, unique per delivery and
unfakeable by payload construction. A transport without a message id falls back to a
**monotonic per-source counter allocated inside the authenticated
ingress** — never a hash of contents two honest packets can share.

**The guard is a cumulative INCREMENT, not a one-shot consumed flag**, and an
earlier revision of this paragraph said "marked consumed BEFORE any ledger
mutation". Read literally that rejects every follow-up correction, so a zero or
understated first submission strands the packet — the exact defect the
cumulative marker was introduced to remove, restored by the sentence describing
the marker. The bound is checked first, the effects apply, and **`alreadyFresh[h]` and
`alreadyRecycled[h]` each increment atomically with their own ledger credit** —
the total is DERIVED from them, never maintained alone. An earlier revision
incremented only the total, which leaves the component accumulators frozen: a
4-fresh/6-recycled packet would then accept 4/0 followed by 4/2, because nothing
advanced `alreadyFresh`, publishing **8 fresh against an authenticated maximum of
4** before the total reached 10 and exhausted the hash. A check is only as good
as the counter it reads.

**A merely "unique migration nonce" does not work, and an earlier revision
offered one as an equal option.** A fresh nonce establishes only that this
SUBMISSION is new, not that this PACKET is. An operator reconstructing the same
legacy packet twice under two fresh nonces passes both the nonce guard and the
`oldWireAmount` bound — and once later packets have replenished the global
`uncounted` balance, the duplicate classifies another packet's funds. The
identity has to come from the delivery, or the phrase "this entry's OWN packet"
means nothing.

The legacy wire supplies no `remitId` — but **the operator must not be the one
asserting the identity either, and an earlier revision left it there.** A hash
"assigned from the delivery's evidence" is unverifiable on-chain: two differently
encoded transaction/log identities for the same arrival, or a single mistyped
one, produce two hashes that the contract cannot tell apart. Each then gets its
own `oldWireAmount` bound, and once a later packet replenishes global
`uncounted` the duplicate classifies **that** packet's custody — which is
precisely the fresh-nonce scheme this paragraph rejects, reintroduced by the
remedy for it.

So the identity is **recorded AT INGRESS by the contract**: the legacy receive
path stamps an immutable delivery identifier when the packet lands — it is
already executing there, and the transport metadata it sees is not
operator-supplied — and the reconciliation **references that stamp** rather than
constructing one. If for some layout no such stamp is available, the entry
requires a verifiable uniqueness proof; what it may never do is trust the
operator not to mint a second hash for one delivery.

**The PRE-UPGRADE inventory has neither, and needs its own bounded scheme.**
Ingress stamping starts when the code ships; the value already sitting in
`rewardBudgetFreshUncounted` arrived before it existed, so those packets have no
stamp and — being long past — no practical uniqueness proof either. Falling back
to operator-assigned identity for them re-opens the hole for exactly the
inventory the bootstrap must classify.

So the pre-upgrade inventory is handled as **one bounded aggregate, not as
per-packet entries**: its total is the `uncounted` balance at the upgrade block
**NET of every on-chain restricted position that overlaps it** — an on-chain
figure the operator does not assert. The netting is load-bearing:
`_quarantineCompensation` increments both `strandedRecoveryReserved` and
`rewardBudgetFreshUncounted` for the same tokens, and the demotion branch does
the same for its counted portion — so the raw aggregate includes
recovery-reserved custody, and classifying it into live `received` or
`recycleBucket` would let claims spend tokens that must stay available for
recovery. Subtract each overlapping subledger at the snapshot — **including the
already-RETURNED overlap, not just the live one.** `sendStrandedReturn`
decrements `strandedRecoveryReserved` and transfers the tokens **without
decrementing `rewardBudgetFreshUncounted`** (`RepatriationFacet.sol:926-930`),
so after quarantining and returning 100 the naive envelope reads
`uncounted 100 − reserved 0 = 100` — classifying value whose tokens have left
the Diamond entirely, headroom backed by unrelated custody. The returned
overlap is on-chain too: `strandedReturnedCumulative` records exactly it, so the
netting stays assertion-free — `uncounted − reservedLive − returnedCumulative`
(each clamped to the overlap actually attributable to the envelope). Or carry
the exclusions through classification — and the bootstrap classifies
against that single recorded bound, under the same conservation and
per-component rules — with a **SNAPSHOT-KEYED aggregate reclassification as
the error path, because the packet-keyed one cannot reach it**. The
reclassification operation defined above binds to a packet hash, and this
envelope exists precisely because the history has no usable packet
identities — so an aggregate imported with a mistaken fresh/recycled split
would otherwise be permanent, leaving false fresh headroom or an underfunded
recycle bucket while the text promised an error path it could not execute.
The bootstrap envelope carries its own identity (the snapshot id the
high-water-mark proof already records), and the aggregate correction keys on
it under the SAME rules as the packet operation: spent attribution first,
replacement custody where the correction moves value, conservation against
the recorded bound.

**A correction MOVES CUSTODY for the unspent share it reattributes, not
only for the spent shortfall.** An unspent fresh share physically sits in
the holder; correcting it to recycled without moving tokens leaves the
recycled ledger pointing at the wrong pool — its next consumer fails or
spends unrelated custody — and the reverse correction strands bucket
custody outside the holder that fresh outflows now debit. So
fresh→recycled moves the amount from the holder's attribution to the
bucket's protected custody, recycled→fresh moves it back, atomically with
the ledger reattribution. **Replacement custody is required only where
the spent debit transfers NOWHERE** — the retain-`paid` boundary, applied
here: a corrected spent split moves its historical debit to the other
side's consumed accounting (`paid` reducing with it, the destination's
consumption rising), so the 6/4-spent-corrected-to-4/6 case settles as
`received = 4, paid = 4`, recycled credit 6 with 2 consumed, original
custody intact — demanding 2 replacement tokens there either blocks a
valid correction or leaves 2 unallocated. Replacement funds only a debit
no authenticated ledger inherits.

**"Spent attribution first" now has a deterministic definition, because
without one it was unanswerable.** Outflows are not debited per packet —
`alreadyFresh[h]` / `alreadyRecycled[h]` record what each packet PUT IN,
while payouts and recycle consumption debit only the aggregates — so "was
packet A's credit spent?" had no ledger to consult, and a correction could
move attribution that had already funded a completed payout, printing an
unbacked credit on the other side (the snapshot-keyed aggregate inherits
the same question). The rule is **FIFO by classification order — per credited era on the
FRESH side, GLOBAL on the RECYCLED side — because each queue must live
where its spending is actually recorded.** The recycled bucket is one
global balance in code: `LibVpfiRecycle.consume` and
`debitRepatriationSurplus` debit it with no era, so era-scoped recycled
queues would face a debit no rule can assign — charge era B's counter and
era A's packet reads forever-unspent, reclassifiable into fresh headroom
after its backing already left. The recycled queue is therefore GLOBAL:
every recycled credit (packet-classified, aggregate-bootstrap, and
non-packet alike) enters one classification-order queue whose outflow
total is the bucket's own cumulative consumption. The FRESH side is the
opposite for the same reason — `received`/`paid` genuinely partition by
era, retired-era claims debit carried balances that never touch live
`paid`, so fresh queues live per credited era. A packet classified into
retired era A is spent by A-era claims that debit A's carried balance and
never touch live `paid`, so a single global `sideOutflowTotal` cannot see
that spending: the credit would read forever-unspent and be movable
without replacement, reusing backing that already paid the claim. Each
credited era therefore keeps its own per-side outflow total and its own
classification queue (the era stamp from ingress already says which), and
each classification entry records ITS era-side's cumulative prefix at the time
it landed; an entry's credit is SPENT to the extent that era-side's
cumulative outflow total exceeds its recorded prefix —
`spent = clamp(sideOutflowTotal − prefixBefore, 0, credit)` — a pure
derivation from totals already kept, no per-outflow bookkeeping.
**Sound only while the sequence is APPEND-ONLY and the counters
MONOTONE — so no correction may decrement `sideOutflowTotal` or edit
an earlier entry's stored prefix.** If reclassifying two spent units
of a 6-credit entry A also dropped the side's outflow total 7 → 5,
a later entry B (prefix 6, 4 credit, truly 1 spent) would read
`clamp(5 − 6, 0, 4) = 0` — a unit that already funded a payout
becomes movable, under-backed custody by successive corrections. The
retain-`paid` rule above is therefore load-bearing HERE too: a
corrected spent split moves its debit to the other side's CONSUMED
accounting while this side's cumulative outflow total is RETAINED
(with the totals retained, A rereads as 4-of-4 spent, B as 1 — every
figure right with no prefix rewritten); where the delivered-bound
arithmetic takes a registered corrective paid-debit, that debit
applies to the HEADROOM aggregate, never to this FIFO's sequencing
counter — the two run on the same events but the ordering counter
only ever grows. A
correction may move only the provably-UNSPENT **and UNRESERVED**
remainder under that order without further requirement — beyond it,
replacement custody is required **only for a spent debit no
authenticated destination ledger inherits** (the boundary stated with
the retain-`paid` rule: a corrected spent split that moves its debit to
the other side's consumed accounting needs no replacement — demanding it
blocks the valid correction). Absence of a completed outflow is not proof
that the credit is free. `recycleBucket = 10` with
`outstandingCommitRecycled = 10` shows zero outflow and zero freedom:
the FIFO test alone would move all 10 to fresh and leave the commitment
outstanding against nothing, failing the next recycled claim or feeding
it unrelated later funding. Movable recycled custody is bounded by the
UNCOMMITTED balance — net of `outstandingCommitRecycled`, the keeper
earmark, and every other standing reservation — unless the correction
atomically retires or reassigns the reservation itself; anything else
requires replacement custody.

**And a correction that REMOVES an unspent entry must shift every later
entry's effective position, or the prefixes it left behind lie.** The
recorded prefix counts the removed credit: classify A then B at 100 each
(B's prefix = 100), reclassify the still-unspent A away, then pay 100 — the
tokens consumed are B's, yet the stale formula reads B as entirely unspent
(`clamp(100 − 100, 0, 100) = 0`) and permits moving B too, without
replacement — an underbacked destination attribution, twice over. So the
normative rule is **spent-ness over the LIVE queue**: outflows consume the
entries that still exist, in classification order, and an entry's effective
prefix is its recorded prefix **net of every reclassification touching
entries classified before it — amounts moved OUT subtract, and amounts
moved IN add**. The adjustment is bidirectional because a correction has a
destination as well as a source: credit moved INTO a side takes its
ORIGINAL classification-order position there (the order is the immutable
thing), so it lands BEFORE later entries and their effective prefixes must
grow by it — subtract-only, after moving 100 into recycled ahead of entry
B, would read a 100-unit recycled outflow as having consumed B when FIFO
consumed the moved credit, and a later valid correction of B would then
demand replacement custody it does not owe. Same ledger, net figures, both
signs. The realization puts the cost where the
rarity is: outflows (hot, permissionless) stay O(1) against the untouched
running totals; a reclassification (a PAUSED, operator-driven correction)
carries a paginated suffix adjustment — or an equivalent removal ledger the
effective-prefix read subtracts — under the same completion proof as every
other paused scan in this design. An earlier revision called the prefix
immutable, "so no later event can re-argue it"; the immutability claim was
the bug — what must be immutable is the ORDER, not the arithmetic.
Per-packet identity is required only where per-packet classification is
attempted; for history, one provable envelope replaces many unprovable
identities.

Step 0 is not defensive padding, but its rationale had to be rewritten with it:
an earlier revision argued in terms of shares summing **above or below the
removed amount**, which step 1 made impossible in both directions — and the
"below" half actively contradicted step 1's requirement that the residual REMAIN
in `uncounted`.

**An untyped arrival is PROTECTED AT INGRESS — `actualReceived` routes
into an `UNCLASSIFIED` holder attribution the moment it lands.** Leaving
the delivery in the shared balance until an administrator classifies it
reopens the window this custody design closes: `uncounted` is a counter,
the legacy epoch stays open indefinitely, a foreign outflow spends the
packet first — and the later delta-checked relocation still SUCCEEDS
whenever any other owner's VPFI remains in the shared balance, moving
that owner's tokens into the holder and publishing apparently-backed
headroom. So the ingress transfer lands in protected custody under the
`UNCLASSIFIED` row, and classification is an IN-HOLDER reattribution —
**unclassified → fresh, recycled, OR restitution**, because the fresh
destination is deficit-aware: an untyped packet is not credited to
`received` until classified, and if `paid > received` at that moment,
the deficit rule above routes the fresh amount it absorbs into the
RESTITUTION attribution — putting it in the live row instead allocates
tokens against zero headroom, unusable and strandable at the next
transition. The authenticated fresh amount splits at the pre-credit
deficit: the absorbed portion to restitution, only the excess to live
backing. Nothing for payroll to race, and nothing for the deficit to
strand.

**The same deficit split governs RECLASSIFICATION into fresh, and the
reverse direction names its debit order.** A recycled→fresh correction
raises `received` exactly as a classification does — under
`paid > received` the absorbed portion creates no headroom, so it routes
to restitution identically, only the excess to the live row. And a
fresh→recycled correction debiting a fresh attribution that spans
restitution AND live custody takes from **LIVE first**: the live portion
is the spendable one whose reattribution the correction machinery
already handles, while restitution-held custody moves only through its
own disposition rules — a correction is not a back door out of the
restitution position.

**A fresh classification MOVES ITS TOKENS, not just its numbers —
in-holder, per the ingress rule above. The Diamond-to-holder relocation
exists ONLY for HISTORICAL pre-holder inventory** (and inherits slice
0's provenance bar there): every post-upgrade untyped arrival is
ingress-protected into the `UNCLASSIFIED` attribution the moment it
lands, so a classification-time relocation for such a packet would mean
it had sat payroll-exposed in the shared balance for the whole
indefinitely-open legacy epoch — and a late relocation over a spent
packet seizes another owner's VPFI, per the ingress rule's own
delta-check argument. And a batch with OUTSTANDING listed obligations is not
classifiable at all**: classification converts batch-scoped backing
into era-wide or global credit, so classifying a live batch lets an
unrelated claim spend what the packet was delivered FOR — day A's sole
eligible batch emptied by a day-B claim through the global ledger. The
ONLY route to classification is the acknowledged PARKED-REMAINDER path
(listed obligations terminal or dispositioned, the batch-bound
acknowledgment recorded); the general reconciliation path classifies
no live batch.** Classification that only debits `uncounted` and
credits `received` publishes holder-capped headroom the holder does not
hold. So classifying a share as FRESH performs an **IN-HOLDER
reattribution — `UNCLASSIFIED` row to fresh row — for every post-upgrade
arrival** (which the ingress rule already protected into the holder at
landing; a shared-balance relocation here would transfer the same
custody twice or seize unrelated Diamond VPFI), while **HISTORICAL
pre-holder inventory alone relocates from the shared balance**
(delta-checked, same act as the ledger credit, under slice 0's
provenance bar). The typed post-upgrade ingresses route their fresh
share into the holder at arrival, same as the untyped ones.

**The EXISTING `recycleBucket` balance gets a paused bootstrap
reconciliation BEFORE the custody switch, and arming gates on it.** An
upgraded deployment can carry a nonzero bucket whose historical custody
sits (or sat) in the shared balance: seeding the new protected row from
the counter or the ambient balance seizes payroll or user custody
wherever the historical bucket is underbacked, while a zero row freezes
already-funded recycled claims and commitments. So the switch runs the
slice-0 family over the bucket itself — provenance proven, replacement
funded, or written down — and the reconciled backing moves into the
protected recycled row before any recycled gate reads it.

**The RECYCLED share of the bootstrap aggregate gets the same
executable-backing reconciliation as the fresh side, because `uncounted`
is a counter, not custody.** The same pre-holder outflows that make
imported fresh history unprovable can have spent this inventory too, and
only the fresh side is holder-capped downstream — so an `uncounted = 100`
snapshot with no tokens behind it would credit `recycleBucket` with 100
that later recycled consumers either fail on or take from unrelated
custody. Before the bucket credit: dedicated backing proven, or
replacement funding, or a write-down of the aggregate's recycled share —
the slice-0 disposition family, applied to the recycled aggregate.

**And the FRESH side of any split is the PRIVILEGED direction, because
fresh is what claims can SPEND.** The component caps validate an entry
against the operator's own reconstruction, so a wrong (or, with a
compromised admin key, hostile) 6/4 split passes its own arithmetic and
immediately exposes tokens as spendable headroom that should back recycled
obligations — and once a false fresh credit is spent, the error path below can
demand replacement funding (where no authenticated ledger inherits the
debit — a correction that moves the debit to the destination's consumed
accounting needs none, per the boundary below), so the reclassification
machinery is corrective, not preventive. A fresh share therefore requires
**authenticated source evidence** (the broadcast-side recorded splits where
the lane carries them) **or delta-checked replacement custody**; absent
both, the entry classifies **conservatively — recycled or unclassified —
and a later evidence-backed reclassification lifts it**. Mis-classifying
real fresh as recycled under-publishes headroom, which is recoverable by
exactly that correction; the reverse spends someone else's backing first
and asks questions later. Asymmetric risk, asymmetric rule.

The live case is a share sum exceeding **`oldWireAmount`**: the writer then
publishes fresh headroom and recycled custody backed by unrelated Diamond VPFI,
and — with the global aggregate — consumes another packet's balance while doing
it. That is an ordinary operator mistake on an administrative entry, so nothing
else catches it.

A share sum **below** `oldWireAmount` is permitted and expected: the difference
is rounding dust, and it **stays in `uncounted`**, never distributed.

**But "permitted" plus a one-shot consumed marker strands the remainder.** An
operator who understates a share — or submits zero by accident — passes the
bound, leaves the balance in `uncounted`, and **burns the packet hash**, so a
corrected entry for that immutable delivery is refused forever. The rule that
tolerates rounding dust would then also tolerate stranding an entire packet.

**And the marker's bound is COMBINED across every way a packet's value
can leave — `transportConsumed + alreadyFresh + alreadyRecycled +
repatriatedOrDisposed ≤ oldWireAmount` — maintained atomically on each
transition, REPATRIATION INCLUDED — with `transportConsumed` SPLIT BY
LEG against the authenticated component caps.** A scalar closes the
total and leaves the components blind: a 4-fresh/6-recycled packet can
fund a 4-fresh transport draw and then still classify 4 fresh — 8 fresh
funded against 4 authenticated, with 4 of recycled commitments left
unbacked, every stated check passing. So `transportConsumedFresh` and
`transportConsumedRecycled` accumulate per packet, and each
authenticated component bound covers its classification counter PLUS
its transport leg (`alreadyFresh + transportConsumedFresh ≤ freshCap`,
recycled likewise), alongside the aggregate wire bound. **Where NO
authenticated component caps exist — the untyped legacy wire — only the
aggregate bound binds, and the leg counters RECORD rather than
enforce**: the legacy frame authenticates the total alone, so demanding
cap checks against caps nobody can authenticate either freezes
transport draws (zero/unset caps) or launders operator-selected numbers
into "authenticated" ones. When evidence-backed classification later
fixes the caps, **the fixing transaction RECONCILES FIRST and the caps
become immutable only after the component invariant holds**: an
already-recorded leg in excess of its incoming cap is (a) REATTRIBUTED
across legs where the other component's cap covers it — the aggregate
was authentic, so a fresh-leg draw against what the evidence now says
was recycled value becomes recycled-leg use, counters moved atomically —
then (b) any excess beyond both components enters the slice-0
disposition family with a **bounded replacement term added to that
component's invariant** (`alreadyFresh + transportConsumedFresh ≤
freshCap + replacementFresh`, the replacement delta-checked custody).
Fixing caps against unreconciled counters would make the invariant
false at birth — the transaction reverting forever or persisting
invalid state, classification unfinalizable, the era terminal blocked. The fourth term counts
NON-CLASSIFICATION exits only** (repatriation, write-off — debited by
the exact remainder leaving through them): an evidence-backed
classification is elsewhere called a "disposition" of a parked
remainder, and letting that meaning bleed in here double-counts it —
100 classified would post 100 to the classification counters AND 100 to
`repatriatedOrDisposed`, 200 against a bound of 100, reverting a valid
operation. A classification debits the classification counters, full
stop.** A packet parked to pending and then
repatriated leaves through a fourth door: no transport draw, no
classification, all counters zero — and once another delivery replenishes
the global `uncounted` aggregate, the departed packet's hash could still
classify its full amount against the newcomer's custody. Executing a
repatriation (or any disposal) of packet-attributed value therefore
exhausts that packet's classifiable remainder in the same act.** The
transport path and the classification path are two doors out of one
packet: pay a targeted claim 10 through the batch and the classification
counters still read zero, so a later full classification — once another
packet has replenished the global `uncounted` aggregate — consumes THAT
packet's custody and publishes backing for tokens already paid out
(classify first and the batch balance is the stale one, symmetrically).
Every transport draw therefore increments the packet's
`transportConsumed` and reduces its classifiable remainder in the same
act; every classification — which the parked-remainder rule makes possible
only AFTER parking — **debits the batch-keyed pending
`(batchId, dayIds, amount)` entry, not the transport balance the
parking already zeroed** (a drawable-balance debit at that point
reverts or double-debits value already moved);
and the three counters share one wire-bounded budget a packet can never
exceed from either direction.

So the marker tracks the **cumulative amount classified per packet hash**, not a
boolean: later entries may classify the remainder up to `oldWireAmount`, and the
hash is exhausted only when the cumulative total reaches it. Replay protection is
preserved — no packet can ever be classified beyond its own amount — while a
mistaken under-classification stays correctable, which a boolean cannot express.

Doing (2) without (1) and (3) is the failure mode; the window exists to land all
three together.

**This window is NOT time-bounded, and an earlier revision of this paragraph
said it was** — directly contradicting the finding above, which establishes that
no safe terminal exists for the legacy lane and makes an **explicitly open**
epoch the design's answer. An implementer following the earlier wording would
close the reconciler on a deadline and strand a legacy packet executed after it.

The contract is: **ADMIN-only and paused per entry, multi-entry, open until a
single explicit finalization that only an observed terminal justifies** — and
for legacy, no such terminal exists today, so it stays open. It is not a
permanent second *ingress*: nothing arrives through it without an administrator
submitting a reconciled entry, which is what bounds it. Authorization, not time.

⚠️ **This rejection applied to d2 and is SUPERSEDED for the legacy lane.** The
argument below — that a post-unpause receipt-level entry adds a permanent
administrative writer authenticating a split from outside the chain — is exactly
why d2 gets a closable gate. But §5c then established that the legacy lane has no
observable terminal, and **selected precisely this mechanism for it**, bound to
packet evidence and paused per entry. Left unqualified, this paragraph rejects
the design's own choice and leaves a delayed pre-d2 packet with no way to be
classified at all.

So: for **legacy**, the packet-evidence-bound, pause-gated epoch **is the
accepted exception and remains open**. The rejection stands for d2, where a
terminal exists and the writer therefore buys nothing.

The original reasoning, which is why the exception is narrow: it adds a
**permanent administrative writer on the received side, authenticating a split
from outside the chain** — the two properties the inversion exists to
eliminate. If a lane genuinely cannot be
drained, that is an escalation to the owner, not an implementer's fallback.

The last two writers are a matched pair and must be changed in one commit: the
failure mode is not that either is individually wrong, but that confirmation and
demotion stop being inverses. **Two separate fixtures, not a round trip.** An earlier revision required a
confirm-then-demote round trip, which **cannot occur through the production state
machine**: `onCompensationDayBroadcastArrived` clears `dc.provisional` on
confirmation, and every later call returns immediately on `if (!dc.provisional)
return;` (`RewardRemittanceFacet.sol:1363-1368`). A test asserting that sequence
either never reaches demotion or bypasses production behaviour — so it could not
have provided the evidence it was cited for.

Instead: a **provisional-confirm fixture** asserting the promotion moves exactly
the fresh component, and a **provisional-demote fixture** asserting the demotion
branch **alone reverses exactly the original provisional credit**. The inverse
property is then proven against the credit each starts from, rather than by
composing two transitions the machine will not compose. Crediting the
whole delivery would re-open the hole on the other side: a remittance of 5 fresh
plus 5 recycled already credits the recycled 5 to the bucket, so crediting 10
here against a fresh-only paid side leaves 5 of false fresh headroom, and a
later fresh payout consumes bucket backing through it. Both sides count fresh;
neither side counts vintage. And a
deployment mid-flight needs a migration answer for counters already populated
under the old meaning — and **"needs an answer" is not an answer, which is what
an earlier revision left here.** Closure 2 is not implementable until this is
specified, because the two obvious bootstraps are each wrong in a different
direction:

- **Treating `rewardBudgetFreshUncounted` as fresh over-credits.** A legacy /
  d2 delivery put its ENTIRE amount there, because the recycled share was never
  transmitted on those wire versions (`LibVaipakam.sol:6267-6271`). Seeding
  `received` from it manufactures fresh headroom backed by recycled tokens —
  the same false-headroom defect as crediting a whole delivery, arriving by a
  different route.
- **Omitting it under-credits**, and permanently: genuinely funded legacy claims
  are rejected forever, with no path to correct them, because the paid history
  that would justify them is user-keyed and cannot be summed on-chain
  (`RewardReporterFacet.sol:1378-1385`).

Neither side is recoverable after the fact, so the bootstrap must be
conservative and it must happen while nothing can claim: **pause, reconcile
off-chain, import, unpause.**

**Both sides get imported, and an earlier revision of this paragraph seeded only
one.** `seedArmedFreshPaid` increments the PAID counter and is already a
one-shot writer (`RewardReporterFacet.sol:1397-1405`); it can neither seed the
broadened RECEIVED side nor be reused. Importing paid history alone therefore
produces `paid > received` on every upgraded mirror and rejects funded legacy
claims permanently — the under-credit failure, arrived at by trying to avoid the
over-credit one.

The reconciliation must therefore cover, and the migration must have a writer
for, each of:

- **Received** — the authenticated legacy-fresh amount actually delivered for
  rewards, across every wire version, including the legacy/d2 deliveries whose
  recycled share was never transmitted.
- **Paid** — not only per-user payouts, but **fresh value absorbed by the
  historical expiry and forfeit paths**, which no per-user reconstruction sees
  at all and which is a genuine outflow under the redefined noun.

  **And administrative role-transition retirement**, which is not an outflow at
  all and is the reason a reconstructed total can be too LOW. On a mirror that
  detached and reattached, the retained role-change writer may already have
  raised `paid` to `received` specifically to retire an otherwise reusable
  residual — with no payout or absorption behind it. A total reconstructed only
  from outflows therefore sits below that watermark, and SETTING the counter to
  it **republishes the residual the retirement existed to kill**.

  So the imported total includes the retirement watermark, **and the rebase never
  reduces the existing paid counter** — `paid = max(existing, reconciled)`. The
  belt-and-braces is deliberate: the watermark is the one input the
  reconciliation cannot derive from history, so a floor protects against getting
  it wrong in the only direction that matters.

**An ingress landing against a carried DEFICIT routes its
deficit-covering portion to an explicit restitution position — allocating
it as live backing strands it.** A new era can open with `paid − received`
positive; the next funding transfer increments `received` without creating
headroom until the deficit clears, so tokens allocated to the live ledger
for that portion back nothing, no claim can ever debit them, and the next
transition carries only `max(received − paid, 0)` — a holder allocation
with no ledger balance and no terminal path. The deficit-covering portion
of any ingress — **and of the two attribution-only credit writers, the
era-terminal transfer and the pending-to-live recovery, which absorb a
deficit exactly as a token ingress does** (a 20-token surplus drained
into a 20-unit deficit leaves zero headroom and 20 tokens the next
transition carries as zero residual — stranded with no terminal path) —
therefore lands in an explicit **restitution/recovery
position** (owner-disposable: repatriation, or a recorded release into
live backing once the deficit's cause is dispositioned), and only the
excess above the deficit is allocated as live era backing.

**And the release INTO live backing has a defined ledger leg, because
custody reattribution alone moves nothing a claim can see.** After a
20-deficit absorbs a 20-ingress, `received == paid` — reattributing the
tokens to the live row leaves headroom at zero; crediting `received`
again would be an unregistered fourth writer double-recording a receipt
already counted. The release SPLITS BY THE DEFICIT'S EVIDENCED CAUSE, which the recorded
disposition must name — because a `paid`-debit is only honest when the
payment never really happened. For an **evidenced ACCOUNTING error**
(a double-recorded payout, a counter written with no transfer behind
it), the release is a **registered corrective `paid`-debit**: owner-gated,
bounded by the evidenced overstatement, atomically moving the custody
restitution→live and reducing `paid` — the record of a payment that did
not occur is corrected, the three-writer `received` contract is
untouched, and `paid`'s writer set carries the entry with the
disposition id. For a **GENUINE deficit** — tokens that really left
beyond authenticated receipts, with **no other authenticated funding
ledger inheriting the debit** — **`paid` is retained**. That qualifier is
the boundary against the reclassification rule, which governs the OTHER
case: a spent entry whose split is corrected (6/4 → 4/6) moves its
historical debit to the recycled-consumed attribution atomically, and
`paid` reduces there WITH the debit — the payment still happened, its
record now lives on the side that actually funded it, and the result
matches a correct-at-ingress split. Retain-`paid` is for a debit that
transfers NOWHERE — money gone from the funding universe (an earlier revision debited it here, which
republishes spent allowance: `received = 80, paid = 100`, fund 20,
debit `paid` to 80, and cumulative payouts reach 120 against 100
authenticated receipts — and it contradicts the `paid = max(existing,
reconciled)` floor stated for exactly this reason). The restitution
custody then never becomes live backing by ledger surgery: it routes to
the harmed/recovery side (repatriation, or funding the harmed position),
and new headroom exists only when funding arrives through the ordinary
`received`-crediting writer, genuinely backed.

**And an imported POSITIVE `received − paid` is history, not money: usable
headroom is capped by the DEDICATED HOLDER'S balance, which starts at
ZERO.** The reconstruction proves what once arrived; it cannot prove the
backing still exists — unrelated shared-balance outflows may have spent it
years ago — and the new holder holds nothing until something funds it. An
imported ledger that authorizes claims against an empty holder either
reverts them or tempts the migration to seed the holder from ambient
custody, which is slice 0's labeling-is-not-proving mistake with a
contract address on it. So the mirror bootstrap follows the canonical
rule: **usable headroom = min(ledger headroom, the ledger's ALLOCATED
holder custody)** — allocated, not the holder's global balance, because
the holder backs several ledgers at once (live era, each retired era's
carried balance, the pending recovery position) and a global-min lets an
unfunded ledger spend a funded one's custody: era A imports a 100 gap and
retires, `fundRewardPool(100)` funds era B, and A reading
`min(100, holderTotal=100)` empties the holder that B's tokens filled.
The holder therefore keeps an internal attribution ledger — every credit
names the ledger it funds, every debit is capped by its consumer's
allocation — and "holder balance" anywhere in this design means the
consumer's allocated share. The
imported figures record history, and headroom becomes SPENDABLE only as
replacement or provenance-backed funding actually lands in the holder;
the gap between the two is an instance of slice 0's shortfall
disposition, decided by the owner, never papered over by a seed.

**And the funding half of that disposition needs a CUSTODY-ONLY writer,
because `fundRewardPool` cannot close an imported gap.** `fundRewardPool`
credits the holder AND `received` in one act — fund 100 against a
100-gap and ledger headroom reads 200 over a 100-token holder: the
shortfall is preserved, one claim later the holder is empty again. The
two executable forms of the disposition are therefore: (a) a
**delta-checked holder credit that does NOT touch `received`** — bounded
by the recorded gap and decrementing it, which keeps the writer contract
intact because it writes no ledger the three registered writers own
(custody in, no headroom published; the imported history it funds was
already recorded); or (b) an **atomic write-down of the imported ledger
figures** — history retained in the record, headroom reduced to what the
holder actually backs. Fund the history or shrink it; what is not
executable is a disposition that promises either while the only funding
writer inflates both sides at once.

So the retained administrative writers are a starting point rather than the
mechanism: `seedArmedFreshPaid` covers one side once, and a
migration-capable writer is needed for the other. That is the concrete reason
they are retained rather than collapsed, and the concrete reason retaining them
is not sufficient. §6 item 1 already anticipated this shape for Option B
and it applies here. It is more work than five `+=` lines — and the five
`+=` lines do not close the hole.

#### LANDED 2026-09-12 — closure 2, first of two PRs: the chokepoints and the fresh-only re-base

What the first PR ships, mapped to the rules above:

- **The claim chokepoint enforces.** `RewardClaimFacet._deliverReward`
  (still exactly one caller) takes the FRESH component as its own argument
  and, before either delivery route runs, calls
  `LibInteractionRewards.chargeDeliveredFresh`: refuse with
  `DeliveredFreshBoundExceeded` when the fresh outflow exceeds the remaining
  delivered headroom, otherwise charge the paid ledger by that fresh amount.
  The per-day storage write inside the share-of-pool walk is gone; only its
  in-memory depletion remains, so later days in one claim still defer against
  the allowance an earlier day used. A pre-`D*` legacy slice, which never
  entered the walk, now meets the bound at the only place its value leaves.
  **And the walk's delivered budget nets that legacy slice first**: the armed
  days price against `bound − legacyFresh` (saturating), the same reservation
  the walk already makes against the 69M pool, so a delivered shortfall still
  DEFERS the armed days rather than pushing the whole claim over the bound
  and reverting it. The read-only preview follows the same order — it quotes
  zero when the legacy legs alone exceed the bound (the claim would revert),
  and prices the armed dry run against what the legacy legs leave — so
  preview and claim keep agreeing on a mirror that has legacy legs. Both
  reservations include the legacy WINDOW the facet settles before the entry
  legs (review r1), and the preview applies the pool cap before the delivered
  test, because the claim truncates its fresh spend to the pool first.
- **The measurement widens with the ledger (matrix row 13, and rows 1 and 5).**
  `_entryExecutableNow` and the expiry sweep's executability test compare the
  claimant's aggregate VINTAGE-BLIND fresh need — armed plus legacy legs plus
  the legacy window, capped at the pool exactly as the claim truncates it —
  against the delivered bound, through a fourth return on the need view
  (`getUserArmedFreshNeedWithLegs`). A predicate that measured only the armed
  need would have read a legacy-only claimant executable while their claim
  reverts at the chokepoint, running their expiry clock through a period they
  could not claim in. And both sweeps DEFER on a delivered shortfall instead of
  letting the reward operation refuse the batch: the wholly-legacy and
  spanning-legacy expiry branches block the entry (no credit, no cursor stamp)
  when its fresh exceeds the allowance, the forfeit chunk returns before any
  state is written, and each facet depletes the allowance by the fresh it
  credited — which is what the reward operation charges.
- **One reward-absorption operation, rejecting before it credits.**
  `LibVpfiRecycle.absorbRewardFresh` bounds, charges and credits in one call;
  the claim's treasury leg, the forfeit sweep and the expiry sweep all go
  through it with their fresh share. Both sweeps keep their per-entry
  allowance; the operation's own refusal is proven directly, since nothing
  live can reach it.
- **The generic tagged credit no longer exists.** `LibVpfiRecycle._credit`
  is private; the three proven non-reward inflows each have their own
  delta-checked operation (`creditNotificationFee`, `creditFullTariff`,
  `creditSpendGatedPerk`) that derives its tag from the transfer it verifies
  against a pre-transfer balance snapshot. A source with no operation has no
  door — the test mutator that used to drive the generic credit now
  dispatches to these same doors and reverts for anything else.
- **The received side is vintage-blind and fresh-only.** The ordinary
  ingress credits the authenticated fresh share whatever days the delivery
  funds (the armed-attributable helper and its straddle refusal are retired;
  an old-wire packet still lands whole in `uncounted`); the compensation
  credit, whose frame carries no recycled share, credits its amount at ingress
  and records it as what a demotion later removes; confirmation promotes
  nothing. The two fixtures the section asks for exist: provisional-confirm
  and provisional-demote, each proven against the credit it starts from.

  > **REVISED 2026-10-13 (#2459 r5) — a provisional credit is HELD APART,
  > not counted at ingress.** Counting it at arrival put a value whose
  > ownership was still unknown to work: with custody eras, a role change
  > carries it into an era's row, a finalization releases it to pending
  > surplus or the live baseline (split under the deficit rule), a drain
  > moves it on, and a staging reservation can take its headroom — so a
  > demotion had to chase it through pooled moves no per-credit record can
  > trace (Codex #2308 r21; #2459 r4, and r5 twice). Now the provisional
  > credit's value goes into a `Provisional` custody row of its own (at the
  > Diamond before activation), counted by neither side of the ledger;
  > confirmation counts it ONCE, by exactly the held figure — the
  > fresh-only, once-only promotion this table's first column described —
  > and credits it to the day's era as an arrival at that moment; demotion
  > moves it untouched into `Unclassified` and records it uncounted. The
  > two fixtures still stand, each against the state it starts from:
  > confirm counts what was held; demote unwinds nothing because nothing
  > was counted. The funding identity gains a third term: delivered =
  > counted + uncounted + held.
  > **Ratified by the owner 2026-10-14** — keep the held-apart rule.
- **The two administrative writers are retained unchanged** — the
  role-transition retirement and `seedArmedFreshPaid`. Their natspec now
  describes the vintage-blind noun.
- **The charge is taken only in the `Mirror` role.** `Canonical` and
  `Unconfigured` still bound at `max` and are not written, because their
  column lands with slice 4 and its migration; `Detached` refuses every fresh
  outflow at the chokepoint, which is closure 3's fail-closed half exercised
  through closure 2's door.

What the SECOND PR carries, deliberately not approximated here: the cutover
apparatus this section specifies for deployments mid-flight — the migration
mode that refuses consumers while the ingresses stay executable (and enters
the expiry predicates with the observation boundary stamped), the open legacy
reconciliation epoch with ingress-stamped packet identities (the
`transportMessageId` port change across the adapter, the five receivers and
the Diamond ingress), the three-bound classification entries with their
cumulative component counters, the bounded reclassification operation with
FIFO spent-ness over the live queue, the netted bootstrap envelope for
pre-upgrade inventory, the `UNCLASSIFIED` ingress attribution, the
restitution position for deficit-covering ingress, the custody-only funding
writer, and `paid = max(existing, reconciled)` on import. On every deployed
chain today the ledger is empty and no mirror is armed, so the first PR
changes no live figure; the second is what makes the redefinition safe for a
chain that has one.

### Sequencing

> **RETIRED — owner decision 2026-10-20: the census is not finished, and no
> decision depends on it any more.** The census exists to answer one question:
> is there grandfathered custody to MOVE on a Diamond this programme will run
> on? That question matters only where real value sits. On those Diamonds, the
> answer is now "nothing" by construction.
>
> **Mainnet: no row, by construction, for all four classes.** Under O1 = A
> (2026-10-07, under "Owner decisions" in slice 2), every Diamond that runs
> slices 2–3 is a fresh deploy. `deploy-mainnet.sh` refuses to broadcast from a
> dirty source tree, so a mainnet Diamond's code is attributable to a committed
> tree from its first block.
>
> - **`vpfiHeld` and `rebateAmount`.** No source path writes a non-zero
>   `vpfiHeld`. Every assignment in `contracts/src` clears it
>   (`LibVPFIDiscount.sol` 996, 1013 and 1164). A non-zero `rebateAmount` is only
>   ever derived from a non-zero `vpfiHeld` at settlement (1014). The path that
>   charged the LIF into `vpfiHeld` was retired by #1352, so a Diamond deployed
>   after it can hold neither row.
> - **Fallback custody and live intent lots.** From slices 2–3 both are
>   vault-held from the first loan. A pre-slice row fails closed by name
>   (`FallbackCustodyNotVaultHeld`, `IntentCustodyNotVaultHeld`) instead of
>   being paid from the Diamond.
>
> **Testnets: the guarantee is weaker, and it does not need to be stronger.**
> This note does NOT certify any testnet Diamond empty under the provenance
> standard ratified on 2026-09-12. It records that no decision now waits on
> that certification. Every testnet Diamond holds only test assets, so a row
> found there would be a defect to fix, not a loss to anyone.
>
> The three active testnet Diamonds are fresh deploys made after slices 2–3
> merged (#2521, 2026-10-16):
>
> - **Base Sepolia `0x2535baC8…`**, 2026-10-17 (#2545). Its source record reads
>   `719172c (dirty)`. That commit descends from #2521, but the uncommitted
>   delta is unrecorded, so its initial code is attributable only to the
>   recorded commit plus that delta. `deploy-testnet.sh` permits a dirty tree.
>   Ten of its facets were re-cut on 2026-10-19 from the clean `dc72b36`
>   (#2581).
> - **Arbitrum Sepolia `0x50199e30…`**, 2026-10-17 (#2545). Its source record
>   names the clean `4edfa02`, a commit on #2545's branch. The squash merge did
>   not carry that commit into `main`'s history, so this repository cannot show
>   its ancestry. On 2026-10-20 GitHub still served it, two commits ahead of
>   #2521's merge commit. That is an observation from outside the repository,
>   not a retained attestation. Ten of its facets were also re-cut on
>   2026-10-19 from `dc72b36`.
> - **BNB testnet `0xfa7685Eb…`**, 2026-10-18 (#2551), from the clean `872545d`.
>
> The RETIRED Diamonds keep whatever custody they hold. That covers the earlier
> Base Sepolia and Arbitrum Sepolia stacks, the archives, and the Ethereum
> Sepolia and OP Sepolia stacks no longer in use. The census found zero rows on
> each wherever rows could be read. Rewards never entered the loop on any of
> them: as of the 2026-09-12 readback, the recycle bucket was 0, the backing
> snapshot was all-zero and the fee entitlement was disabled.
>
> Their claim paths stay deployed and are NOT contained. A legacy-slice or
> canonical payout there is still balance-backed (§2), so a claim could in
> principle draw on whatever VPFI that Diamond holds, including any custody row
> the census could not read. **This is accepted, not closed**, and the
> acceptance rests on one fact: those Diamonds hold only test assets.
>
> One rule keeps it that way. **A retired Diamond is never armed, never funded
> with reward VPFI, and never refreshed.** If containment is ever wanted
> anyway, the lever is pausing that Diamond, which is an owner-gated write.
>
> **What brings the census question back.** Any of these:
>
> - a proposal to arm, fund or upgrade a retired Diamond;
> - a mainnet Diamond deployed from a dirty tree;
> - an in-place upgrade of a pre-slice Diamond that holds real value.
>
> Each would reverse a premise above.
>
> **What this retires.**
>
> - PR #2095 (the calibrated, era-complete storage read, closed unmerged at
>   review round 28).
> - The census items still listed as outstanding below: the calibrated read,
>   the artifact corrections and the authoritative arb-sepolia scope.
> - The archive-RPC rerun.
> - The migration halves of slices 0–3 for every class, and with them the
>   slice-0 shortfall disposition, which could only arise from a found row.
>
> **What it does NOT retire.**
>
> - **The prospective isolation.** Slices 2–3 and the delivered bound are
>   shipped behaviour, and the ⚠️ paragraph below still holds.
> - **The arming gate's deployment assertion.** Before arming a Diamond, assert
>   per chain that it runs the fixed code and that its reward-custody cutover
>   has run (`docs/ops/GovernanceRunbook.md`, Gate A).
>
> **What stays as history, not as a live gate.**
>
> - The committed artifact (`census/grandfathered-custody-census.json`, run 26
>   and later): zero rows in every class wherever rows could be read.
> - The tooling that produced it.

**RATIFIED 2026-09-07: a read-only GRANDFATHERED CENSUS runs FIRST, before
any migration machinery is written.** Slices 0–3 exist only to move four
GRANDFATHERED custody classes; the path that creates `vpfiHeld` was retired
by #1352, and the FunctionalSpecs say plainly that a platform deployed
fresh has no such loans. So the population is an empirical question with a
cheap answer, and it decides the size of everything below: **if a class is
empty on every deployed chain, its slice's MIGRATION half collapses to a
certified no-op — and the shortfall disposition slice 0 would otherwise put to
the owner does not arise at all**, because there is nothing to be short of.
That certification carries the condition stated two paragraphs down, and the
census's own verdict now carries it too (Codex #2070 r13 P1): "empty at block
X" retires the movers only if no qualifying row can be written after X and
before the isolation lands — a row written in that window sits in shared
custody with no migration path once the movers are gone. The artifact records
`migrationRetirable` with its reason, and a run whose deployments still route
a custody surface (the census cannot see a freeze, so a routed surface is
assumed live) reports the migration half as *not yet retirable* and names the
re-run that would earn it: after a producer freeze that has finalized, or after
isolation is deployed.

⚠️ **The census retires MIGRATION, never the prospective producer/consumer
changes, and an earlier revision of this paragraph said "its slice collapses"
without that qualifier.** The producers are still live:
`RiskFacet._fullCollateralTransferFallback`,
`DefaultedFacet._fullCollateralTransferFallback` and `SwapToRepayIntentFacet`
can all create a qualifying row the moment after a read-only census reads zero.
Slices 2 and 3 carry the changes that keep such a row out of the shared balance
in the first place; dropping them because today's population is empty leaves
every FUTURE row commingled and reachable by a reward payout — which is the
defect #1566 exists to close, reintroduced by way of an optimisation.

So the census answers exactly one question — *is there anything to move?* — and
"no" removes the moving, the shortfall disposition and the operator ceremony
that would have accompanied it. It does not remove the isolation. A slice may
be certified a no-op in FULL only under one of two conditions: the scan was
taken under a producer freeze at cutover, or the prospective custody changes
are already deployed on that chain.

The census is READ-ONLY and enumerates, per deployed chain and per class:
the grandfathered `vpfiHeld` rows, the `fallbackSnapshot` custody rows, the
live VPFI-denominated intent commits (`custodialCollateral`), and the
prepay/rebate rows — each with its count and total, plus the loan-id range
scanned so the result is reproducible. Its output is a committed artifact,
because "the set was empty" is a claim a later reader must be able to
re-run rather than trust: an empty result certifies the no-op, and a
non-empty one is what carries the owner the shortfall question, with
figures attached.

**The census is `packages/contracts/scripts/census-grandfathered-custody.mjs`**
and its artifact is `docs/DesignsAndPlans/census/grandfathered-custody-census.json`.
Three properties are deliberate, and each closes a way the census could have
reported a comfortable answer it had not earned:

- **Class 3 is read from LIVE STATE, and its absence has two proofs.** The
  primary read is `getIntentCommit`, the facet's own view: both teardown
  paths `delete s.intentCommits`, and the view reverts `IntentNoCommit`
  exactly when `commit.orderHash == 0`, so that revert IS the proof of
  absence — while any OTHER revert propagates rather than being read as an
  empty row. That read is history-INDEPENDENT, which is what makes it usable —
  public nodes prune, and an earlier revision of this census reconstructed the
  class from the event lifecycle and was left unable to answer on a pruned
  endpoint.

  **The census unit is a DEPLOYMENT, not a chain** (Codex #2070 r5 P1). A
  `--fresh` redeploy archives the OFF-chain artifact under `.archive/` and
  cannot wipe ON-chain storage — the redeploy guard permits orphaning prior
  state deliberately (ReleaseNotes-2026-05-11). So every retained Diamond is
  censused: the live one plus each archived one, nineteen in all across the
  five chains at the time of writing. The global verdict requires every
  deployment, and a partial run cannot claim it.

  **The inventory is the COMMITTED manifest,
  `contracts/deployments/archive-manifest.json`** (Codex #2070 r6 P1):
  `.gitignore` excludes the local `.archive/` directories, so a census that
  enumerated them would, on a clean checkout, silently see only the five live
  artifacts and pass its own coverage check against that same reduced set. The
  census enumerates from the manifest; the local tree serves only to detect
  that the manifest is stale (a hard refusal). And the writer that regenerates
  it may ADD entries but never silently DROP one (r7 P1): from a clean
  checkout the local tree is empty, and an unguarded rewrite would have
  replaced the fourteen-entry inventory with nothing — the manifest's own
  hole, one door over. Dropping needs an explicit override and prints what it
  drops.

  **Every writer of the manifest is ONE module, and it serializes** (Codex
  #2070 r12 P1). The deploy scripts each carried an inline read-modify-write
  of the file; two chains running `--fresh` at once could both read the old
  inventory, each append only its own archive and overwrite in either order —
  both reporting success, both then moving their prior artifacts into the
  gitignored tree, and the last writer silently dropping the other Diamond
  from the committed record. Reproduced before fixing: twelve concurrent
  appends through the old writer left three entries, every process exiting
  zero, three trials in a row. `packages/contracts/scripts/archive-manifest.mjs`
  is now the only writer, used by both deploy scripts and by the census's
  regeneration: an exclusive `mkdir` lock (atomic on every platform, no
  `flock` dependency), a merge over the file as it stands *inside* the lock,
  an atomic rename, and a read-back that verifies the entry by content before
  "recorded" is printed. A lock it cannot take fails non-zero and the deploy
  aborts before anything is moved; a lock whose owner is dead and old is
  broken, a lock whose owner is alive is never broken. A conflicting record —
  same slug and stamp, different content — is refused rather than resolved by
  whichever write came last. Twelve concurrent appends through the module keep
  twelve entries with nothing left behind, and a `node:test` suite exercises
  that with real processes in CI.

  **Every row is filtered to this deployment's VPFI** (Codex #2070 r5 P2). The
  four classes are VPFI custody specifically — the shared VPFI balance is the
  design's whole premise — so a fallback snapshot or intent commit whose asset
  is USDC or WETH is outside scope. Those rows are recorded as excluded, never
  silently dropped. Classes 1 and 4 are VPFI by construction. A deployment
  whose artifact names no VPFI token cannot be scoped and is INDETERMINATE.

  ⚠️ **An UNROUTED getter is a different case and is NOT a proof of absence.**
  An earlier revision of this bullet said "an unrouted surface cannot have
  produced a commit, which settles the class without touching a single loan",
  and called both proofs history-independent. That is wrong (Codex #2070 r2 P1):
  routing is mutable and the producer `commitSwapToRepayIntent` has its own
  selector, so a facet cut in, used, and later cut out leaves rows the missing
  getter cannot see. Where the getter is unrouted the class rests on the
  Diamond's `DiamondCut` history — which is NOT history-independent. Do not
  reintroduce the shortcut; it is the one that made two chains read as proven
  when neither was.

  **Two history-free bounds prove every class empty; two more that an
  earlier revision claimed do NOT, and are withdrawn** (Codex #2070 r6, two
  P1s). The withdrawals matter more than the survivors:

  - **A zero VPFI balance proves the rows are UNBACKED, not absent.** §0 of
    this design is the counterexample: reward payouts may already have spent
    the backing while the row — the entitlement — survives. Zero VPFI with
    live rows is the WORST case for slice 0, not a no-op. The balance is now
    recorded per deployment as `diamondVpfiBacking`, set against the rows'
    total as `backingShortfall` — the figure the reconciliation needs — and
    never used to certify emptiness.
  - **`FunctionDoesNotExist` on every custody selector proves they are
    unrouted NOW, not that they never wrote rows.** Facets can be cut in,
    write loan-keyed rows, and be cut out with storage intact. Recorded as
    `custodySurfaceUnrouted`; not a proof.

  What survives: (1) no code at the address — **but only at a block known to
  be at or after the deployment** (r7 P1): `0x` at a height before the
  contract existed proves nothing, so a census block older than the recorded
  `deployBlock` is refused outright, and an empty-code read on a deployment
  with no recorded deploy height is indeterminate, not proven — and (4) zero
  loans ever created where the loan counter is routed, every class being
  loan-keyed. One more rule of scope (r7 P2): a row whose asset cannot be
  COMPARED because no VPFI token resolved is recorded as unknown, not filed as
  non-VPFI, and its class stays indeterminate unless a surviving bound
  applies. Beyond those,
  the only proof is a STATE READ of the rows themselves: through a routed
  getter, or — the open follow-up — a calibrated storage read, proven against
  a routed getter on a live row before it is trusted. Each is a state read an endpoint cannot
  misreport by omission. (1) **No code at the recorded address** — nothing
  on-chain to census. (2) ~~No custody surface routed~~ and (3) ~~zero VPFI
  held~~ — **both withdrawn as proofs**, above; both remain recorded facts
  (`custodySurfaceUnrouted`, `diamondVpfiBacking`). A contract that reverts EMPTY on every
  selector is none of these: it is not a Vaipakam Diamond at all (one
  base-sepolia archive, 18 KB at the recorded address), and it is
  INDETERMINATE with its artifact flagged for correction, never "empty".

  (4) **No loan ever created.** All four classes are per-loan rows
  (`borrowerLifRebate[loanId]`, `fallbackSnapshot[loanId]`,
  `intentCommits[loanId]`), and loan ids exist only by creation — so a Diamond
  whose loan counter is zero cannot hold a row in any of them. This bound
  needs neither a VPFI token nor asset scoping, which is exactly what settles a
  `--fresh` snapshot whose artifact names no token and whose Diamond never
  minted a loan. It is taken only when the counter AND the enumeration agree
  on zero; a non-zero counter with an empty scan is already a hard refusal.

  Enumeration is then a refinement, not the proof: where it is possible the
  per-loan counts are reported; where the metrics surface is unrouted and no
  bound has proven emptiness, the deployment is indeterminate — a recorded
  result inside coverage, not a thrown failure that drops it from the verdict.

  **One block identity per chain — with NO exception** (Codex #2070 r8 P1;
  an earlier revision of this paragraph called a mid-run split "an honest
  exception", and it was a hole). When a chain is downgraded to `safe`
  part-way through, every result already collected for it was read at the old
  `finalized` height, and a row created on one of those Diamonds between the
  two heights would be absent from every result while present at the report's
  effective state. The downgrade now DISCARDS that chain's results and reruns
  the whole chain at `safe`; the artifact carries one block identity per
  chain, and says so.

  **The archive step records the archive — BEFORE it moves anything** (r8
  P1, corrected r9 P1). `archive_chain_state` in `deploy-testnet.sh` and
  `deploy-mainnet.sh` first reconciles every local archive the committed
  manifest does not yet list (a half-failed earlier run must not leave a
  retired Diamond unrecorded forever), then records the artifact it is about
  to archive while it is still in place, and only then performs the move;
  either step failing aborts with nothing moved. The r8 revision appended
  AFTER the move, so a failed append stranded the archive unrecorded and the
  next `--fresh` had no top-level artifact left to revisit. Without any of
  this, a clean checkout would have no local entry for the staleness check
  to detect — the manifest would read complete while omitting the retired
  Diamond. The check is the operation, and it runs first.

  **The mainnet dirty-tree gate takes two readings, and both must be clean**
  (r9 P1, corrected r10 P1, completed r11 P1). The gate runs after the
  archive step, which by then has written the manifest AND moved the tracked
  `addresses.json` and `deployment_source.json` into the gitignored tree — so
  a whole-tree diff reports the deploy's own deliberate output as uncommitted
  changes and aborts every `--fresh` after a destructive archive. The r9
  revision excluded only the manifest, which left the moved artifacts
  tripping it; the r10 revision judged only the start-of-run snapshot, which
  let a source file edited *during* the preflight or archive work be built
  and broadcast while the stamp said clean. The landed shape is the one
  #1502 asks for: the start snapshot (whole tree, taken before anything is
  written) AND one helper, `source_tree_dirty_now`, that re-reads the tree
  live with the deploy's own output root — `contracts/deployments`, the only
  place the run writes — excluded. One directory boundary, never an allowlist
  of inputs and never an enumeration of outputs. The same helper refuses
  again immediately before the first broadcast, and at the end of the run,
  after the last source-consuming step, it can only RECORD: the contracts are
  already on chain, so the stamp carries the "(dirty)" marker rather than the
  script exiting between an irreversible effect and its record. Testnet
  carries the identical helper for the late stamp only, since a rehearsal
  records rather than refuses.

  **The inventory is a UNION** (r9 P1). A chain retired on purpose, or whose
  `--fresh` aborted between archiving and writing its new artifact, has no
  live `addresses.json`; iterating only live chains silently dropped its
  committed archives from both the staleness check and the expansion, and the
  coverage check then agreed with an incomplete population. The census
  enumerates live slugs ∪ manifest slugs, and checks staleness over every
  local `.archive/` regardless of a live artifact.

  **The VPFI token read propagates every failure** (r8 P1). `setVPFIToken`
  permits rotations, so the artifact can lag the live token; a swallowed
  rate-limit or transport failure that fell back to the artifact would read
  the old token's balance and file rows denominated in the live VPFI as
  non-VPFI. The census falls back to the artifact only when the selector is
  confirmed unrouted — by the loupe, or by the Diamond fallback's own
  `FunctionDoesNotExist` — and lets every other failure surface.

  Two further method points. **The VPFI token is resolved on-chain first**
  (`getVPFIToken()`, when routed) and only then from the artifact, so the
  balance bound rests on the Diamond's own answer where one exists. And **one
  block identity is resolved per chain**, so every deployment on it reads the
  same finalized state. Arbitrum Sepolia's public RPC keeps a MOVING state
  window and its `finalized` tag lags far enough behind head that the
  finalized block can fall out of that window between two calls — one
  deployment reads fine and the next gets `metadata is not found` at the very
  same height. The census classifies that as a pruned read and, once per
  chain, **re-resolves the chain at `safe` and retries the deployment**:
  `safe` is still a finality tag by the chain's own definition, so the
  degradation stays reorg-resistant, and the artifact's `blockTag` says it
  happened. It never falls to `latest` — that is the reorg-able head the
  census refuses to certify against.

  **Arbitrum Sepolia's `finalized` turned out to be effectively unservable
  from public non-archive endpoints, in two different ways.** The official
  endpoint is a load balancer over replicas that are not equally synced: it
  answers `metadata is not found, <N>` where N is the replica's OWN head, and
  when N is *below* the requested block the replica is simply behind — the
  state exists and the next request may land on a replica that has it. That
  is a transient, not pruning, and reading it as pruning failed deployments a
  live sibling had just read at the same height. The census now retries such
  reads with backoff (a reported height at or above the requested block is
  the genuine pruned case and is not retried). publicnode's node fails the
  other way — `historical state … is not available` at the finalized height
  for every deployment — because Arbitrum's L1-anchored finality lags beyond
  its state window entirely. Both messages are classified as pruned reads.

  **An archive can name the SAME Diamond as the live artifact** (a
  config-only snapshot). Coverage stays per artifact, which is what the
  archive finding asked for, but the chain is not read twice: the later entry
  reuses the earlier result under its own label and records
  `duplicateOfDeployment`.

  **And the cut history can only REFUTE, never certify** (Codex #2070 r5 P1).
  Every continuity test over `eth_getLogs` — zero-cut refusal, an `Add` per
  routed selector — proves the scan saw *some* of the history, never all of
  it: an omitted `Add`/`Remove` pair for the producer nets to zero routing
  change and is invisible to any such test, while a commit written inside that
  interval may still be live. So where the getter is unrouted, class 3 is
  **INDETERMINATE** (Codex #2070 r7 P2 — an earlier revision of this sentence
  said a zero VPFI balance settled it; that is the withdrawn bound, and a
  method section that kept saying it would have re-certified a live but
  unbacked row as absent). The only state read that proves a row absent is a
  read of the ROW: a routed getter, or a calibrated storage slot proven
  against a routed getter on a live row first. The balance is recorded as
  backing; the cut scan is retained and can downgrade (producer seen routed),
  but its passing is not evidence.

  The scan's result now says that about itself (Codex #2070 r12 P2). Its
  positive shape — a nested `proven: true` reading "no commit can ever have
  been created" beside an outer indeterminate verdict — survived the r5
  withdrawal and reached the committed artifact for two deployments, where a
  consumer could take the nested claim as authoritative. The reading is
  refutation-only in its own fields: a `verdict` of `refuted` (the producer is
  or was routed — rows may exist), `unreadable` (the history was not read in
  full) or `not-refuted` (nothing in the returned history routes the producer
  and the current surface is accounted for — the strongest reading available,
  and still not a proof), with a `refuted` flag and no `proven` field at all.
  A comment that still said a zero balance "settles class 3" with the getter
  unrouted was retired at the same time; the implementation never did that
  after r6, but a comment instructing the next implementer to is the same
  hole waiting. And a chain restart on the safe downgrade now also discards
  that chain's recorded *failures*, not only its results — a transient failure
  logged at the finalized height would otherwise report a recovered chain as
  failed and fail the run.

  **A chain's census height never moves backwards across committed runs**
  (found regenerating the artifact for r12, not by review). Run 15 read
  op-sepolia at a `finalized` height 1.46 million blocks — about 34 days —
  BELOW the height run 14 had committed ninety minutes earlier. A finalized
  head cannot do that; the official endpoint's load balancer was serving a
  stale replica's finality tag on most requests, with no error, and its `safe`
  sat below its own `finalized`, which the protocol forbids. The reading was a
  true state at the height it named and the artifact would have said so — and
  a consumer comparing the two artifacts would have seen the platform
  un-see a month of op-sepolia state under a "current finality" label. The
  census now loads the committed artifact's height for every chain before it
  resolves a block, refuses any finality tag below that floor (or above the
  endpoint's own head), retries the finality read across replicas, and on
  persistence records the chain as failed rather than certify at an older
  height. Proven able to fire: a doctored prior of 999999999999 for op-sepolia
  was refused after seven attempts with a partial artifact and exit 1, the
  canonical file untouched. An explicit `--block` is exempt — a deliberate
  historical re-read stays possible. Since the official endpoint kept serving
  the stale tag on most requests, op-sepolia's default endpoint is now
  publicnode, which served consistent finality and every state read (its
  pruned receipts make the cut-history reading `unreadable` there, which costs
  nothing now that the reading is refutation-only); each result records the
  endpoint host that served it.

  **Round 13 (Codex #2070) closed five more doors in the same tools.** The
  census regeneration of the manifest collected its replacement list *before*
  taking the lock, so an append that won the lock in between was overwritten
  by the stale list — collection now runs inside the lock, in the module, with
  the never-drop policy beside it, so every regeneration path has both and a
  test asserts the lock is held during collection. The testnet script's
  reconcile had been placed inside the existing-Diamond branch, which is
  skipped in exactly the half-failed case it repairs; it now runs on every
  `--fresh` before the live artifact is consulted, as mainnet's does. An
  unreadable prior artifact used to disable the height floor silently — it now
  aborts, naming the committed copy as the recovery — and the artifact itself
  is written by temp-and-rename so an interrupted run cannot leave a truncated
  one behind. The block-identity re-read (hash pinned at resolution equals hash
  now) was applied only at the end of a full enumeration; the early returns for
  a bounded deployment could emit a proven verdict without it, so it now runs
  before every proven-capable return. And one more comment calling the cut
  history "a complete proof" was retired.

  **Round 14 closed two races inside the census itself.** The inventory was
  three reads with windows between them — manifest, local archives, live
  artifacts — and a `--fresh` landing in a window could append its retiring
  Diamond to the manifest after the census had read it and move the live
  artifact before the census looked for it, leaving the Diamond on neither
  side while the coverage check, computed from the same reduced list, agreed.
  The inventory is now one snapshot under the manifest lock, manifest first:
  because the deploy appends under that lock before it moves anything, a
  retiring Diamond is always on at least one side. And the canonical artifact
  was replaced by an unconditional rename: two full runs that both loaded the
  same floor could finish out of order, and the slower one, having resolved an
  earlier finality height, would overwrite a newer snapshot that had seen a
  fresh row. The replacement now runs under the artifact's own lock, re-reads
  the file immediately before the rename, and refuses if any chain's committed
  height exceeds this run's — the start-of-run floor and this end-of-run check
  together close the window. Both are unit-tested with the lock observed held
  during the comparison.

  **Round 15 tightened both of those.** The replacement guard compared heights
  only, so two runs at equal finalized heights straddling a `--fresh` — the
  later one carrying the newly retired Diamond — could finish out of order and
  the earlier one overwrite the more complete artifact; the guard now also
  refuses any snapshot that drops a deployment the committed artifact covers
  (a corrected address under the same archived label may replace, since the
  run's inventory came from the committed manifest under its lock). And the
  stale-lock break was itself a race: two waiters could both observe one dead
  lock, and the second could delete the first's freshly acquired lock. Breaking
  is now claimed — one exclusive claim file inside the observed directory,
  `wx`-created so exactly one claimant wins — and revalidated by re-reading the
  owner immediately before deletion, withdrawing if a live owner has taken
  over. Eight processes breaking one dead lock at once all land their appends.

  **Round 16 closed the last three doors in those two guards.** The
  replacement identity omitted the Diamond address, and the census deliberately
  let a same-label correction replace — which meant an erroneous in-place
  correction of an archived artifact from X to Y could silently retire X, and
  any custody X holds, from the evidence; the identity is now `slug|label|
  diamond`, and displacing an address is an audited act: the manifest
  regeneration refuses a same-key Diamond change without its explicit override
  (other field corrections stay permitted), and the census refuses the snapshot
  unless the displaced address is named with `--acknowledge-displaced-diamond`,
  in which case the report records it under `displacedDiamonds` with the
  address that replaced it — the displaced address stays on record either way.
  A result was reused across artifacts naming the same Diamond regardless of
  their VPFI metadata, but where the token getter is unrouted the artifact's
  token is what scopes rows, so two config snapshots straddling a token
  rotation would file a live row as non-VPFI under the first and copy that
  verdict to the second; reuse now requires identical scoping metadata, and the
  one such pair in the inventory (arb-sepolia's 01-36-25Z archive carries no
  token) is scanned on its own. And an ownerless stale lock — a writer that
  died between creating the directory and writing its owner — could never be
  recovered, because creating the claim file bumped the directory's age; the
  revalidation is anchored on the directory's inode captured before the claim
  instead of a re-measured age.

  **Round 17 closed five more, all in the same two guards and the lock.** The
  no-code bound needed CREATION EVIDENCE: a known deploy height only orders the
  read after the deployment, it does not show code was ever at the address, so
  an archived artifact recording a wrong address would read empty and be
  certified while the real retired Diamond went uncensused — an empty read now
  proves emptiness only with code present at the recorded deploy block, and is
  indeterminate when that is absent or unreadable, with the reason recorded.
  The replacement identity now includes the EFFECTIVE scoping token
  (`slug|label|diamond|scope`), because with the token getter unrouted a
  changed artifact token re-scopes which rows count; the acknowledgement names
  the deployment (`--acknowledge-identity-change <slug|label>`), the report
  records the previous and new identity under `identityChanges`, and those
  records are CARRIED FORWARD from the committed artifact on every replacement
  so an acknowledged change stays on record for good (the previous form,
  `displacedDiamonds`, dropped after one subsequent run and is migrated into
  the new list). The inventory this run scanned was a snapshot at its start; it
  is now re-taken under the manifest lock at publication and the write refused
  if the population differs at all, so a `--fresh` that began and finished
  during the run cannot leave a verdict describing a population that no longer
  exists. And the lock's owner is now published with an exclusive create, and
  only when no breaker's claim exists — a process suspended past the stale
  window between creating the directory and writing its owner used to be able
  to resume and enter alongside the breaker that had just claimed and
  revalidated the directory; now the first to publish wins and the other goes
  back to waiting, and a claim seen after publishing makes the acquirer
  withdraw its own owner file (never the directory) and wait. Seventeen tests.

  **Round 18 replaced the lock's takeover protocol rather than patch it a
  fourth time.** The check-then-withdraw handoff of round 17 could orphan an
  ownerless directory (acquirer publishes and sees a claim; claimant sees the
  live owner and withdraws; acquirer withdraws too; everyone waits). The rule
  now is that the OWNER FILE is the lock and the directory is only the atomic
  create that lets one process publish first; only the holder ever removes the
  directory, at release. Acquisition publishes the owner with an exclusive
  create, and that create is the whole decision — no check, no withdrawal. An
  ownerless stale directory is taken over by the same exclusive create, so a
  creator that resumes late finds the owner already there and waits. A
  dead-owner directory is taken over in place: one claimant wins the claim
  file, re-verifies the dead owner and the directory's inode, and atomically
  renames its own owner file over the dead one — the directory is never
  re-created, which a test asserts by inode. In the census, the manifest lock
  is now held from the publication-time inventory re-check through the
  artifact rename (manifest lock outside, artifact lock inside, always in that
  order), so a `--fresh` cannot commit between the comparison and the
  publication; and that comparison covers the complete inventory record,
  including `chainId` and `deployBlock`, since a permitted deploy-block
  correction changes the ordering check this run applied (and, until round
  30 retired it, the no-code creation evidence). Finally the
  manifest regeneration acknowledges a displacement BY KEY —
  `--acknowledge-manifest-displacement <slug|stamp>` — rather than through the
  blanket force flag, which had never forwarded it at all; the scheduled
  correction of the non-Diamond archive is exactly this flow. Nineteen tests.

  **Round 19: one finding.** The publication-time inventory re-check lived
  inside the regression callback, which the guarded write invokes only when a
  prior file exists — so the very first artifact written into a directory
  skipped it. It now runs unconditionally under the manifest lock before the
  guarded write, and prints that it ran; a first write into an empty directory
  shows the line.

  **Round 20 closed four.** An acknowledged displacement removed the displaced
  Diamond from the sole committed inventory, so a later census would copy its
  address into `identityChanges` from a prior report but never scan it again —
  rows written to the still-callable old Diamond after the last census that
  saw it could be certified away. A displacement now RETAINS the old entry as
  a censusable record under a derived stamp (`<stamp>@displaced-<n>`, flagged
  `displaced`), which the census enumerates as its own deployment and every
  regeneration preserves without counting it as a drop. The deploy scripts
  write the live artifact through forge outside any lock, so a census holding
  the manifest lock through its publication could still miss a Diamond that
  went live inside that window; each deploy now bumps a `liveGeneration`
  counter in the manifest, under the lock, immediately after the live
  artifact lands, and the census refuses to publish if the counter it read at
  its start differs from the one it reads at publication (a Diamond that goes
  live after the census block is out of scope by construction — no code at
  that block — so the residual window between the forge write and the bump
  cannot hide custody; the counter makes the "inventory unchanged" claim
  precise). On the contracts, `setIsCanonicalRewardChain(false)` stamped the
  role unconditionally, so an idempotent false→false write on a
  never-configured deployment moved it from `Unconfigured` to `Detached` —
  the zero bound — from an admin call whose emitted update read as a no-op;
  it now stamps only when enabling the flag or demoting a chain that was
  canonical, with a test. And the runbook and knob handbook overstated
  detachment as "reward payouts stop": the zero delivered-fresh bound stops
  payouts funded from delivered-fresh budget only — schedule rewards paid
  before arming and recycled-funded legs still settle — so both now say so
  and name the reward-facet pause as the actual kill-switch.

  **Round 22 withdrew the last inference the census made from an artifact.**
  Where the token getter is unrouted, the census had taken the artifact's
  VPFI token as the scope for classes 2 and 3; but `setVPFIToken` permits
  rotations, and a Diamond that rotated from A to B before its getter was cut
  out leaves an artifact saying A, so a live row denominated in B would be
  filed as non-VPFI and the class certified empty. Confirming the getter is
  unrouted now says nothing about whether the token ever changed, and a
  rotation-event history can only refute. The artifact token is still used to
  read and file rows, so a reader sees what it would have scoped, but it never
  certifies: classes 2 and 3 stay indeterminate unless the scope came from the
  chain itself or the no-loans bound settles them, and every result records
  `vpfiScopeAuthoritative`. The one deployment this touches is arb-sepolia's
  live Diamond, whose getter is unrouted, so its standing moves to
  indeterminate on those two classes. The replacement guard also now refuses
  an equal-height hash conflict — two runs that read different block hashes at
  the same finalized height describe different chain states, and neither may
  silently replace the other. On the documentation side: zeroing the base on
  a CANONICAL chain does not detach it, because `Canonical` dominates a base;
  the canonical chain is demoted with `setIsCanonicalRewardChain(false)`, and
  the handbook, runbook and setter NatSpec now say which write detaches which
  role and that only delivered-fresh-funded payouts stop; and the storage
  field's NatSpec no longer claims the bit is set whenever either setter has
  run, since the idempotent false write stamps nothing.

  **Found while regenerating for round 22: the census process was PINNED to a
  lagging replica.** Runs 18 and 21 both lost arb-sepolia's archives to
  `metadata is not found, <height>` after the full retry budget, while twelve
  fresh connections to the same endpoint read the same block cleanly at the
  same moment. Node's global fetch keeps a connection alive indefinitely under
  continuous load, and a load-balanced public endpoint then keeps routing the
  process to whichever replica it first landed on — every retry reused the
  same connection to the same replica. The census now supplies viem's
  transport with a fetch built on Node's own http(s) agents (the undici
  dispatcher is not resolvable from this package) and ROTATES the connection
  pool before every lagging-replica retry and every stale-finality retry, so
  a retry is balanced anew; each rotation is logged. That alone was not
  enough: a targeted arb-sepolia run rotated through all eight retries and
  still met a replica 35,000 blocks behind, and a direct experiment at the
  height the run had chosen as finalized found twelve of twelve HTTP/1.1 reads
  and ten of twelve HTTP/2 reads landing on replicas that had not reached it —
  the finality tag was answered consistently, the STATE reads were not. Two
  further rules follow. The finality tag is now resolved from six fresh
  connections and the LOWEST height wins: a lagging replica's finalized block
  is still a finalized block, so the minimum is reorg-proof and servable by
  every replica sampled, and the committed-height floor still applies. And
  when a state read outlasts the rotated retries on a lagging replica, the
  chain is re-resolved AT that replica's reported head — below the finalized
  block, so finalized by construction — with its hash fetched by number, and
  restarted there through the same discard-and-requeue the `safe` downgrade
  uses, bounded to two such caps per chain; the tag recorded on every result
  names the cap. A run therefore reads each chain at the highest finalized
  height its endpoint can actually serve, never at one only its freshest
  replica has. Even that was not enough on the day: the official endpoint's
  lagging heads sat BELOW the committed floor, so no cap could be taken
  without regressing the artifact, and three full runs lost arb-sepolia. The
  census refused honestly each time — a partial run is never canonical — and
  arb-sepolia's default endpoint is now Tenderly's public gateway, which
  answered the same finalized height as the official endpoint, served state
  there, at the floor and 200,000 blocks back, answered log ranges, and
  censused all four deployments at FINALIZED with no downgrade and no
  rotation; the official endpoint remains the documented alternative through
  the per-chain override, and every result records the host that served it.

  **Round 23 made the replacement guard a pure function and gave it two more
  rules.** Finality samples at one height with different hashes are now
  refused outright — two replicas answering the same height with different
  hashes are on different forks, and since every later state read is pinned
  by number only, a read could come from the other fork while the end-of-run
  identity check happened to land on the chosen one. And a HIGHER snapshot is
  progress only if it descends from the committed one: when a chain's census
  block is resolved, the run fetches the hash its endpoint reports at the
  committed height, and the guard refuses the replacement unless that hash is
  the committed block's — a block 101 whose ancestor at 100 differs from the
  committed block 100 is a fork, and overwriting would un-see custody
  recorded on the prior branch; unverifiable ancestry refuses too. The guard
  (`snapshotRegression`) and the sample picker (`pickFinalitySample`) are now
  pure, exported functions with every rule pinned by a unit test — height
  regression, equal-height hash conflict, ancestry, dropped and acknowledged
  identities with carry-forward — and the script's entry point runs only when
  executed directly, so the module is importable for those tests. On the
  operator side, detaching a CANONICAL chain takes both writes in a stated
  order: zero the base first (the flag dominates, so no mirror window opens),
  then clear the flag; the reverse resolves `Mirror` in between with
  delivered-fresh payouts enabled. The runbook, handbook and setter NatSpec
  say so.

  **Round 24 replaced the ancestry evidence with a proof, and made the live
  publication observable.** Asking a load-balanced endpoint which hash it
  serves by number at the committed height linked nothing to the proposed
  block: one replica could supply the committed fork at 100 and another a
  conflicting finalized fork at 101, and the guard would accept. Ancestry is
  now proven by a PARENT-HASH LINK WALK: every block from the committed height
  to the proposed one is fetched by number in batches, the first must carry the
  committed hash, the last the proposed hash, and every block's `parentHash`
  must be the previous block's hash — a replica serving a different fork for
  any height breaks a link. The walk is bounded by `--ancestry-walk-max`
  (default 250,000 blocks, raised deliberately when a chain has gone
  uncensused for longer) and its batching is ADAPTIVE — public endpoints
  differ (measured with a user agent set: `sepolia.base.org` accepts 25 block
  reads per request, Tenderly's Arbitrum gateway 10, publicnode 100; single
  reads run at about two per second everywhere), so ANY failure of a batched
  request halves the batch down to single reads and doubles the pause — an
  endpoint that rejects an oversized batch answers with a single error object
  that viem's batch decoder reports as an unknown failure, not a rate limit —
  and only a failure at single reads propagates; after twenty clean batches
  the pause halves back toward its base and the batch grows by one, staying
  below the smallest size the endpoint refused; and up to three batches are in
  flight at once, the link check running over the concatenated blocks in
  order so concurrency never weakens the proof (1,501 arb-sepolia blocks in 87
  seconds through Tenderly). A walk that fails now prints its reason rather
  than leaving it for the guard to surface at publication. The fetch adapter
  also sends a user agent, since Cloudflare-fronted endpoints reject the empty
  signature outright. The evidence is
  gathered for the snapshot this run actually replaces — the chain's partial
  file for a `--chain` run, whose heights also join the monotonic floor —
  rather than always for the canonical artifact, which had left a repeated
  partial run permanently unverifiable. And the deploy scripts' single
  generation bump after the forge write left a window a census holding the
  lock could not see; publication is now two-phase: `live-begin` marks the
  chain as publishing under the lock before the broadcast, `live-end` clears
  the marker and bumps the generation after the artifact lands, and a census
  that takes the lock in between — at its start snapshot or at its
  publication — sees the marker and refuses. A second begin on a chain already
  publishing is refused unless the recording process is dead; a crashed deploy
  is cleared by running `live-end`.

  **Round 25 found the population was still short by one, and closed three
  more doors.** The quick-loop deploy (`deploy-chain.sh --fresh`) retires the
  prior artifact to a gitignored sidecar, `addresses.prior-rehearsal.<ts>.json`,
  and never recorded it anywhere; the census only collected `.archive/`, so a
  Diamond retired that way vanished from the population — and one had:
  op-sepolia's `0x933f99ae…`, retired on 2026-05-06, was on this machine and in
  no inventory. Sidecars are now collected as archived deployments under the
  stamp `prior-rehearsal-<ts>`, `deploy-chain.sh` records the prior artifact
  before it moves it (reconciling any sidecar an earlier run left unrecorded,
  and aborting rather than moving if it cannot record) and marks its broadcast
  with the same two-phase protocol, and the manifest was regenerated to fifteen
  entries — so the census population is twenty deployments from run 24. The
  publication marker was bound to the short-lived `live-begin` process, dead
  the moment the command returned, so a concurrent deploy could take it over
  and the first deploy's `live-end` would then clear the second's marker mid-
  broadcast; the marker now carries a durable per-deploy token and the deploy
  SHELL's pid, `live-end` must present the same token (or `--force`, for a
  crashed deploy), and a takeover needs the shell to be dead. And the ancestry
  evidence was gathered once, for the first block a chain resolved, while the
  lagging-head cap and a failed full run's partial output could both change
  what was actually compared: evidence is now bound to the proposed block's
  number and hash, the guard refuses evidence bound to any other block, a cap
  walks again to the capped block, and before publication the run reloads the
  file it will actually replace and walks again for any chain whose evidence
  is missing or bound elsewhere.

  **Round 26 closed the last unmarked path and the last automatic takeover.**
  The two-phase publication lived only in the wrapper scripts while four
  documents still showed a bare `forge script DeployDiamond --broadcast`,
  which rewrites `addresses.json` with no marker and no generation change.
  The protocol is now enforced where the write happens: `Deployments.sol`
  gates the identity-bearing keys (`diamond`, `vpfiToken`, `vpfiMirror`,
  `chainId`, `deployBlock`) on `VAIPAKAM_LIVE_PUBLICATION_TOKEN` MATCHING the
  in-progress marker the manifest holds for that chain's slug — the three
  wrappers export the token right after `live-begin`, so a direct broadcast
  (no token) and an exported token with no marker both revert before the
  artifact changes; facet-address keys stay ungated so the in-place refresh
  scripts are unaffected, a run that writes nothing never reaches the gate,
  and the local Anvil chain is exempt on the same ground the census excludes
  it (its artifact is gitignored and outside the inventory). `deploy-chain.sh` marks before its first identity write and
  clears after its last, so a resumed run that skips the Diamond step is
  covered too, and the four documents now route every broadcast through a
  wrapper. And a marker whose deploy shell is dead is no longer taken over
  automatically — the forge child can outlive the shell and still write the
  artifact — so `live-begin` refuses any existing marker and the operator
  passes `--force` only after checking for a live child.

  **Round 27 closed three doors the previous two rounds had left ajar.**
  First, `DEPLOY_SKIP_ARTIFACTS` was honoured anywhere, so a live broadcast
  carrying it — stale in the environment, say — deployed a Diamond with no
  artifact, no marker and no generation bump, exactly the deployment the
  inventory cannot see; and the round-26 gate message advertised it. The
  skip is now one pure rule (`Deployments.artifactWriteMode`): honoured only
  on Anvil or under `forge test`, refused on a live broadcast at the top of
  `DeployDiamond.runWith` before any transaction, and a dry-run never writes
  because its addresses are simulated; the wrappers refuse a stale flag
  before taking the marker. Second, the child check the round-26 message
  prescribed could not find an orphan: `pgrep -P` keys on the dead parent
  and an orphan is reparented. The durable identity is the PROCESS GROUP,
  which the orphan keeps, so `live-begin` records it and `--force` is
  verified against it — refused while the group has a live member outside
  the caller's own lineage, or while the process table cannot be read at
  all. Third, the lagging-head cap called a lower block "finalized by
  construction", which holds only if that block is an ancestor of the
  finalized block this run resolved; a lagging replica on a competing fork
  is not. The cap now stands only after a parent-hash walk from the resolved
  block down to the head proves the descent, and the committed-floor walk
  runs after it as before.

  **Round 28 moved the attribution of every state read from a height to a
  block.** The finality sampler refused conflicting hashes only among samples
  that shared a height: with one replica at 100 on hash A and another at 101
  on hash B it chose A's block without asking what B held at 100, and every
  state read was then pinned by NUMBER — so a replica on a competing fork
  could serve another block's state at that height while an identity check
  that happened to land on the agreeing replica passed, and a mixed snapshot
  could certify custody empty. Every state read (the Diamond calls, the
  code-presence read, the creation evidence at the deploy block, the VPFI
  balance) is now pinned by BLOCK HASH under EIP-1898 with the canonical
  requirement set, which all five census endpoints honour: a replica that
  lacks the block errors and is rotated away, one that holds it on a side
  fork refuses, and the read that answers is attributable to exactly one
  block. The hash the run pins is sampled across fresh connections both after
  the lowest height is chosen and at every identity check before a proven
  verdict, and any disagreement refuses the certification. A hash-pinned
  error no longer carries the lagging replica's head, so the retry asks the
  same connection pool for it: below the pinned height it feeds the cap, at or
  above it the replica is on a competing fork and is rotated away, never
  capped at.

  **Round 29 bound the creation evidence to the census chain.** The
  no-code proof needs evidence that the recorded address was ever a contract,
  read at the artifact's deploy block; round 28 pinned that read to the
  deploy block's hash but nothing tied that block to the census block, so a
  replica on a competing fork could supply its own deploy-height block with
  code on it and the census chain's empty address would be certified with
  evidence from another history. A parent-hash walk over the months between
  the two blocks is out of reach, so the binding is made by one replica in
  one request: a JSON-RPC batch reads the code at the deploy block and at the
  census block, both hash-pinned with the canonical requirement, and a
  replica can answer both only if both are on its canonical chain — on one
  chain the lower block is an ancestor of the higher. The deploy-block hash
  is sampled across fresh connections first, and the census half of the pair
  must agree with the census read or the pair is refused. The hash the
  evidence was read at is recorded with the verdict.

  **Round 30 retired the no-code proof instead of binding it further.** The
  batch binding assumed one HTTP request reaches one backend, which a gateway
  that dispatches batch members independently does not guarantee — and
  looking for what would bind the two reads cryptographically exposed that
  the state they were meant to certify cannot exist. Every deployment in the
  inventory postdates Cancun on its chain, and under EIP-6780 a contract
  deletes itself only inside the transaction that created it, so a contract
  that once lived at an address still has its code at every later block. No
  code at the hash-pinned finalized census block therefore means no
  persistent contract EVER lived at the recorded address on that chain: the
  artifact names no Diamond, and the deployment's real Diamond, if the
  deploy happened at all, is uncensused. That is a coverage gap — the same
  verdict as an address holding a non-Diamond — undetermined until the
  operator corrects the artifact from the broadcast record. "No code here
  with code at the deploy block", the pair round 17 certified as proven,
  cannot occur on one post-Cancun chain; any read producing it came from two
  histories, which is precisely what rounds 28 and 29 kept finding. Rows at
  the empty address are indeed impossible (storage cannot outlive code, and a
  CREATE-derived address carries no EIP-7702 delegation), but the census
  certifies deployments, not addresses. No proof in the standing count rested
  on it: the eight proven deployments are six with no loan ever created and
  two enumerated. The deploy-block ordering check stays — a census block that
  predates the deployment describes nothing — and the README's cross-chain
  step no longer shows a bare broadcast, since `deploy-chain.sh` runs it
  inside the marked window.

  **Round 31 closed the second forced door and the wrapper's overwrite.** A
  forced `live-end` cleared a marker with none of the process-group proof a
  forced `live-begin` demands, so an orphaned forge could still write the
  artifact after a census had published against the cleared marker; one
  shared proof of death now sits behind both doors. `deploy-chain.sh` would
  redeploy over a committed `addresses.json` when `--fresh` was omitted,
  with nothing archiving the retired Diamond into the manifest; it now
  refuses an existing Diamond without `--fresh` or `--resume`, as the
  testnet and mainnet wrappers already did, and both testnet guides pass
  `--fresh`. The release-note fragment stated the retired no-code rule
  alongside the new one and now states only the new one, and the lens
  NatSpec separates a Mirror's satisfiable zero bound from Detached's
  role-enforced zero, whose recovery is re-attachment rather than funding.

  **Round 32 removed two remaining ways to reach a write without proof.**
  The wrapper's `--resume` was exempt from the existing-Diamond refusal
  outright, yet its step markers and snapshots are gitignored, so a resume
  from a fresh checkout had no marker, treated the Diamond step as not done,
  and would broadcast a new Diamond over the committed one; the exemption
  now requires the Diamond step marker and the post-broadcast snapshot
  naming the very Diamond the artifact names, and anything less is
  `--fresh`'s job. And the marker protocol could record a marker with no
  process group when the shell's pid could not be placed, after which a
  forced door fell back to the shell's own liveness, which proves nothing
  about its forge child; `live-begin` now refuses to record such a marker,
  and both forced doors fail closed on one, with no fallback.
  Hand-computed storage slots were never an option: they fail SILENTLY as
  zero, manufacturing the exact "empty" result the census exists to
  establish. The event reconstruction is retained behind `--corroborate` as
  an independent second source.
- **Scanning nothing is a HARD ERROR**, and "could not determine" is never
  recorded as "empty". If the chain reports loans ever created and
  enumeration returns none, or the enumerated count disagrees with
  pagination's own total, the run fails; and any class the endpoint could not
  establish is marked `indeterminate`, which blocks the empty verdict rather
  than passing as a zero.
- **An empty result is only trusted once the machinery has been shown to
  DISCRIMINATE.** An all-zero census is indistinguishable from a broken one
  by inspection, so each read path was made to produce a non-empty answer:
  the identical log path returned 21 `LoanInitiated` events against 21
  enumerated loan ids on Base Sepolia; the per-loan view calls resolved for
  every enumerated id; the loupe probe reports `routed=true` on the three
  chains that cut the facet and `routed=false` on the two that do not,
  matching their deployment artifacts; and the revert classifier was shown to
  distinguish `IntentNoCommit` from `FunctionDoesNotExist` — it surfaced the
  latter as a failure on op-sepolia rather than silently counting it as an
  absent commit.

**RESULT (2026-09-09, run 26 — all TWENTY retained deployments across five
chains, inventory from the committed manifest (fifteen archived, one of them
the quick-loop sidecar round 25 found uncounted), the two unsound bounds
withdrawn, every chain read at or above the height the previous committed run
certified and proven to DESCEND from it by a parent-hash link walk, the
serving endpoint, producer liveness and scope authority recorded on every
result, a result shared between artifacts only when their scoping metadata is
identical, and an artifact-sourced token never certifying a scope-dependent
class): eight deployments are PROVEN EMPTY on every class; twelve are
INDETERMINATE on at least one.** 215 loan reads were made across the twenty
artifacts (nineteen distinct Diamonds: arb-sepolia's 01-36-25Z archive names
the live Diamond but records no VPFI token, and since that Diamond does not
route the token getter it is scanned on its own and cannot be scoped); **zero
rows were found in any class on any deployment where rows could be read**;
every Diamond whose VPFI token resolves holds zero, and no backing shortfall
exists anywhere rows were readable. The artifact records `migrationRetirable:
false` — the population is not yet established empty, and sixteen of the
twenty deployments still route a custody surface, so even a fully proven run
would report the migration half as not yet retirable until it follows a
finalized producer freeze or an isolation deploy. The twentieth deployment is
the op-sepolia Diamond the quick-loop deploy had retired to a sidecar on
2026-05-06 (`0x933f99ae…`, 13 loans): classes 1, 2 and 4 read empty through
routed getters and class 3 is indeterminate for the same reason as its
siblings — the intent getter is unrouted. arb-sepolia's live Diamond stays
indeterminate on classes 2 and 3: its token getter is unrouted, so its scope
came from the artifact, and an artifact token reads and files rows but never
certifies. Runs 15 to 25, made while closing the round-12 to round-25
findings, reached the standing of their day for every deployment they
completed; the discarded ones fell to a stale finality height, a partial
endpoint stamp, later rules, the official arb-sepolia endpoint's lagging
replicas (which is why that chain now reads through Tenderly's gateway), and
an ancestry walk that had not yet learned to shrink its batches. The walks in
run 26: 34,082 arb-sepolia blocks in 1,354 s, 22,529 bnb-testnet blocks in
1,071 s, 5,641 op-sepolia blocks in 224 s, 4,798 base-sepolia blocks in 442 s,
928 sepolia blocks in 19 s. How each deployment stands:

| Standing | Deployments | Basis |
| --- | --- | --- |
| proven — enumerated | 2 | every loan read through routed getters in all four classes, scope from the chain: 0 rows |
| proven — `no-loans-ever-created` | 6 | loan counter is zero (state read) and every class is loan-keyed |
| indeterminate on classes 2 and 3 | 1 | `arb-sepolia/live`: classes 1/4 enumerated empty and 0 rows read in 2/3 by the artifact's token, but the token getter is unrouted, so the scope is not authoritative — a rotation could postdate the artifact |
| indeterminate on class 3 ONLY | 6 | classes 1/2/4 enumerated empty; the intent getter is unrouted, so `intentCommits` cannot be read (arb-sepolia ×2 archives, base-sepolia 06-30 archive, op-sepolia live, sepolia 05-10 archive) |
| indeterminate on every class | 3 | bare shells: every custody selector unrouted TODAY, storage unreadable without a getter |
| indeterminate on every class | 1 | `base-sepolia/.archive/2026-07-01T01-03-39Z`: the recorded address is not a Vaipakam Diamond |
| indeterminate on every class | 1 | `arb-sepolia/.archive/2026-07-01T01-36-25Z`: names the live Diamond but records no VPFI token, and that Diamond does not route the token getter, so the rows cannot be scoped from this artifact (the live twin scopes from its own artifact's token) |

**Why the honest count is eight and not eighteen.** An earlier run of this
census reported eighteen proven, on the strength of a zero VPFI balance and of
`FunctionDoesNotExist` on every custody selector. Both are withdrawn above:
the first proves rows would be unbacked, not absent; the second proves the
selectors are unrouted now, not that they never wrote rows. The eight
deployments that moved from "proven" to "indeterminate" did not change; the
proof did; the later moves to nine and then eight came from the round-16 reuse
rule and the round-22 scope rule, and the twentieth deployment arrived
indeterminate on class 3 like its siblings. Nothing in the twelve indeterminate
deployments is EVIDENCE of a row — no
read anywhere returned one — but absence of a row is a claim about storage,
and it is made only where storage was actually read.

**The archive-endpoint re-run is not the remedy — and neither was the balance
bound.** An earlier revision retired the re-run on the strength of the balance
bound; the bound is withdrawn (above), so class 3 on every deployment whose
intent getter is unrouted is OPEN again — but not to history, which can only
refute. The remedy is a **calibrated storage read** of
`intentCommits[loanId].orderHash`: the slot derived from the `Storage` layout,
proven against a routed getter on a live commit before it is trusted, then
applied where the getter is absent. What follows below is the trail of how cut
history was found wanting; it is kept because it is why the design moved to
state reads — and why the next step is a state read of the rows, not of the
balance.

The unrouted-getter chains rest on the Diamond's `DiamondCut` history, because
an unrouted getter alone is not proof of absence — routing is mutable, the
producer has its own selector, and a facet cut in and later cut out leaves rows
behind (Codex #2070 P1). That scan **discriminates** — demonstrated, not assumed: on one run sepolia
returned three real cuts, found the producer in none of them, and earned
`proven`, while op-sepolia returned **zero**. Zero cannot be true of a Diamond
that exists, since every one emits at least one cut at deploy, so the history
was not read at all.

**And then sepolia returned zero on the next run, from the same endpoint and
the same address.** That is not a change on-chain; it is the endpoint answering
the identical query two different ways within the hour. So a `proven` earned
through the cut-history path on a public endpoint is **not reproducible**, and
the census now records both unrouted chains as indeterminate. The flakiness is
evidence for the guard rather than against it: a run that had only ever seen
the three-cut answer would have certified sepolia on a result the next run
could not reproduce.

op-sepolia additionally has no logs whatsoever at its recorded `deployBlock`,
and the public endpoint prunes state, so the true creation block cannot be
recovered by bisection there either.

Zero cuts is a hard refusal, not a proof. **The first revision of this scan
returned zero on both unrouted chains and reported both as proven** — an empty
scan manufacturing the comfortable answer, which is the exact failure this
census exists to refuse, reintroduced by the machinery meant to prevent it.

**Outstanding — four items, and none is an archive endpoint.**

1. **A calibrated storage read.** The eight deployments indeterminate for
   want of a getter (five on class 3, three shells on every class) can be
   settled only by reading the rows' storage directly: the slot of
   `intentCommits[loanId].orderHash` (and, for the shells, the loan counter and
   the other three mappings) derived from the `Storage` layout, **proven
   against a routed getter on a live row before it is trusted** — a slot that
   is merely computed fails silently as zero, which is the one answer this
   census must never manufacture. Calibration needs a live intent commit,
   which no deployed chain currently has; an anvil deployment can create one.
   Until that read exists those cells stay indeterminate, and
   `allClassesEmpty` stays `false` — deliberately.
2. **Identify or correct the `base-sepolia/.archive/2026-07-01T01-03-39Z`
   artifact.** Its recorded `diamond` (`0x760e5727…`) holds 18 KB of code
   that is not a Vaipakam Diamond. Either the address is wrong in the artifact
   or an unrelated contract was recorded as the Diamond at that redeploy; the
   census cannot tell which and will not guess.
3. **Complete the `arb-sepolia/.archive/2026-07-01T01-36-25Z` artifact's VPFI
   token.** It names the live Diamond, which does not route the token getter,
   and records no token, so nothing in that artifact can scope its rows. The
   live artifact records the mirror token; whether the archived snapshot was
   taken under the same token is a fact about that snapshot, not something the
   census may infer from its twin — the round-16 rule exists precisely because
   two snapshots can straddle a rotation. Recording the token (an artifact
   correction, operator-gated like item 2, and one that regeneration of the
   manifest treats as a permitted non-identity correction) lets the next run
   read it — though under item 4 it still cannot certify.
4. **An authoritative VPFI scope for arb-sepolia's live Diamond.** Its
   token getter is unrouted, so the only scope available is the artifact's,
   which the round-22 rule reads but never certifies: a rotation via
   `setVPFIToken` could postdate it. Routing `getVPFIToken` on that Diamond
   (a facet cut, operator-gated) or a calibrated read of the token's storage
   slot — proven against a routed getter on another deployment first, the
   same discipline as item 1 — is what settles its classes 2 and 3.

**The refusal was then confirmed independently, and the confirmation is the
part worth keeping.** Archive `eth_getCode` probes bound the Diamond's creation
to `(43,137,050, 43,150,533]`: **no code at the artifact's recorded
`deployBlock`** (43,137,050), code present by 43,150,533. So the scan's lower
bound was *valid* — the contract genuinely did not exist before it — and the
range was not the problem. Querying the public endpoint for **any** log from
that address across the whole creation window returns **zero**, with no error,
even though the contract demonstrably came into existence inside it.

⚠️ **Separately: `contracts/deployments/op-sepolia/addresses.json` carries a
`deployBlock` at which the Diamond has no code.** That is a data defect in its
own right — every history scan keyed to it starts from a block the contract did
not exist at, and a value wrong in the other direction would silently *truncate*
a scan instead. It did not cause the (since-retired) cut-history indeterminate
— the value happens to be a valid lower bound — but it must not be trusted as
ground truth. **Operator
action: correct the artifact from the true creation block**, which a bisection
against an archive endpoint pins exactly.

The scanning machinery itself was audited and cleared: `fetchRange` surfaces a
pruned range, retries a rate limit with backoff and then throws, and narrows an
unknown refusal to a single block before throwing — there is no path that
swallows a failure into a short result. The zero really was a successful,
empty answer.

So that endpoint prunes receipts as well as state and reports the gap as
**emptiness rather than as failure**. There is no error to catch and no
exception to classify; the only signal is a count that cannot be true. That is
precisely why the zero-cut check has to be an assertion about the *result*
rather than a `try`/`catch` around the request — and why "the scan came back
clean" is worth nothing here until something proves the scan could have come
back dirty.

(The census's other four chains are unaffected: three read live state through a
routed getter, and sepolia's cut history returned three real cuts.)

**Only after the census does slice sequencing begin.** Closure 3's RESOLVER
is independent and small and can land early — but its
**canonical matrix cells cannot land before slice 4**, and an earlier revision
of this sequencing line said the whole closure could go "first and alone".
Landing the cells first switches every canonical reward consumer from `max` to
an uninitialized zero `received` and freezes them (§5c states this in full). So
the standalone early piece is the resolver plus the **`Detached`-only**
behaviour; the canonical column lands with slice 4 and its migration. Closure 2 is
the larger piece and shares its migration question with nothing else. Neither
depends on Option F, and F depends on neither — the three closures are
genuinely parallel, which is why arming waits on all of them rather than on a
chain.

#### LANDED 2026-09-07 — the resolver, four-state, with `Detached`-only behaviour

Shipped as the standalone early piece described above, with the **four-state**
correction §5c records (the three-state form would have frozen two live
deployments):

- `LibVaipakam.RewardRole` + `LibVaipakam.rewardRole`, total over the role
  storage; `isMirrorRewardChain` redefined AS `role == Mirror`, which is
  exactly equivalent to the expression it replaced, so all fourteen readers
  keep their behaviour verbatim.
- `Storage.rewardRoleConfigured`, stamped by **both** role setters. Appended to
  the struct (layout-safe) and defaulting to `false`, which is correct for
  every canonical, mirror, or never-configured chain — **but a Diamond
  configured and then detached under the pre-field setters needs a BACKFILL
  on in-place upgrade** (r10 P2; an earlier revision of this line said "no
  migration"): zero-initialised, it would resolve `Unconfigured` (fail-open)
  where it must be `Detached`, and state cannot tell the two apart. The
  refresh requires `REWARD_ROLE_EXPECTED_<PREFIX>`, reads the role back while
  paused, and stamps a declared-detached chain via `setBaseChainId(0)`. See
  the four-state section for the full rule.
- `Detached` behaviour at the sites that need no new machinery: the bound
  itself returns `0` (row 14), and the forfeit-sweep allowance, expiry-sweep
  allowance, expiry payability test and the executability predicate
  (rows 1, 5, 12, 13) now **ask the bound instead of re-deriving the role**.
  Each of those four was a local re-derivation that handed `Detached` an
  unbounded allowance; because `deliveredFreshBound` already returns `max` for
  Canonical and Unconfigured, collapsing them is behaviour-preserving for
  every other role.
- Rows 3, 4, 7 (the reportability and mirror-only authorization gates) were
  **already correct** for `Detached` — they fail closed on `!Mirror`.
- `RewardReporterFacet.getRewardRole()` exposes the resolved role. The raw
  fields cannot determine it, which is not a theoretical complaint: reading
  them off the live chains is what produced the wrong classification this
  correction fixes.

**Deferred with the machinery they depend on**, and deliberately not
approximated: rows 1/5's transport-epoch-then-era-balance ordering, rows 2/6's
fell-through-only paid-delta rule, and row 13's prepared-coverage preparation
operation. Until those land a `Detached` chain bounds at a flat zero — the safe
direction, and the one §5c warns makes a retired era immortal. **That warning
is not yet live and must not be forgotten**: no chain can reach `Detached`
without an operator action, and none has, so there is no era to strand. The
constraint is that the era machinery must land *before* a chain is detached in
anger, not before this piece ships.

The canonical column still lands with slice 4, unchanged.

## 5d. PLAN — slice 4 in three PRs, and where closure 2's second PR sits (2026-09-12, revised after review round 1)

**Status:** implementation plan, written after closure 2's first PR (#2151)
was opened and before any slice-4 code exists. It maps the rules of §5b
(slice 4), §5c (the matrix and the era-bound carry-forward) and §5c's closure-2
cutover onto PRs an implementer can open in order, with the dependency each
carries. Every rule cited here is stated normatively above; this section adds
only the cut and the sequence. Nothing in it changes a ratified decision. The
first draft of this section was reviewed (PR #2153: seventeen findings in
round 1, ten in round 2) and every finding is folded in below where it
applies; the places are marked.

### The holder: one contract, a stable lifecycle

The dedicated custody holder of §5b is a Diamond-owned contract that holds
VPFI and exposes only a Diamond-gated transfer surface — **it keeps no
ledger**. The attribution ledger lives in `LibVaipakam.Storage` (review r2):
rows for LIVE FRESH, one row per retired ERA, RECYCLED, RECOVERY (stranded
returns, entitlement-bounded), OVERAGE, PENDING SURPLUS (a `Detached`
era's terminal remainder awaiting an active era — distinct from RECOVERY, so
the `…FromRecovery` dispatches can never draw it; review r2), INTENT,
UNCLASSIFIED and RESTITUTION — credited only after a delta-checked ingress or
a registered attribution transfer, and debited only by the Diamond's reward
outflows to a named recipient. Two invariants, pinned as Foundry invariants:
the sum of attributed rows never exceeds the holder's balance, and no row goes
negative. "Holder balance" anywhere in this design means a consumer's
ALLOCATED row, never the global balance (§5c: a global-min lets an unfunded
ledger spend a funded one's custody).

**Its lifecycle is part of the design, not of the deploy script** (review
r1): the holder's address is persisted in the deployment artifact
(`addresses.json`, a typed field on `Deployment`) and read back, the
Diamond's binding to it is one-shot, and an in-place facet refresh NEVER
deploys or rebinds a holder — a refresh that did would leave every attributed
row in the old contract while the Diamond read an empty one. Replacing the
holder is its own paused ceremony, and because the ledger is Diamond storage
rather than a mapping inside the holder, it copies nothing unbounded (review
r2): the successor is deployed and bound as pending, the old holder's ENTIRE
balance is transferred to it in one Diamond-gated call, the pointer flips
atomically in the same transaction, and the ledger — untouched — now
describes the new custody. No per-row migration, no pagination, no gas
ceiling; a defective or compromised holder is replaceable at any size.

### The cut

Slice 4 is three PRs, because its parts have different deployment
consequences and blast radius, and one of them depends on closure 2's cutover
apparatus.

**Slice 4 PR A — the holder and the migration writers. Deployable dark: no
payout, gate or funding path changes behaviour, and no protocol writer can
fund the holder yet (an unsolicited ERC-20 transfer to its public address
remains possible and shows only as the unattributed remainder — review r5).**

> **LANDED — PR #2158.** `RewardCustodyHolder` (non-upgradeable, immutable
> `DIAMOND`, four Diamond-gated releases — `release` for an ERC-20,
> `releaseNative`, `releaseERC721` and `releaseERC1155` for what can be
> forced or delivered into the address; no receiver hook, so safe NFT
> transfers into a constructed holder are refused by the token — review
> r13/r16/r27), `RewardCustodyFacet` (the Diamond
> CONSTRUCTS its own holders — one-shot bind; a paused replacement that
> creates the successor, moves the whole balance and flips the pointer in
> one transaction, verifying BOTH ends of the move — the successor grew and
> the previous holder was debited by exactly what was released, the one
> measured move a predecessor recovery goes through as well (review r15) —
> and reporting any dust already at the predicted address as unattributed
> rather than refusing; `rebaseArmedFreshPaid`; a read surface incl. the raw
> received/paid pair that reports an unreadable balance as unknown), the
> `RewardCustodyRow` enum and FOUR appended storage fields — the holder
> pointer, the attribution rows, the one-shot rebase guard and the registry
> of Diamond-constructed holders that authenticates every sweep and recovery
> (review r13; the count said three until review r15; a three-field NFT
> inbound pin added at review r29 was withdrawn again at the post-cap
> review, since a Diamond-as-treasury has no NFT withdrawal path and the NFT
> sweeps now refuse it). No externally
> supplied address is ever accepted as a holder (review r3). Two things the
> review added to this plan: the in-place refresh runs the rebase itself,
> paused, after the role backfill and before service resumes
> (`ARMED_FRESH_PAID_TOTAL` or `ARMED_FRESH_REBASE_NO_HISTORY=true`, the
> seed's refuse-to-default posture), and the rebase refuses a nonzero import
> — or any import over a nonzero paid OR received counter — on an INACTIVE
> role, so a detached chain with history on either side keeps its guard open
> for the re-attachment ceremony rather than closing the door on a deficit
> (review r5: a pre-role-field chain detached before residual retirement
> carries `received > 0, paid == 0`). Replacement is run
> through `ReplaceRewardCustodyHolder.s.sol` — directly while one key holds
> the roles, or staged after governance handover (the Pauser Safe's `pause` —
> ALWAYS executed immediately before the switch, whatever the pause state was
> at staging, since an auto-pause window can lapse and an authorised unpause
> can resume service during the Timelock delay — and the Timelock's
> `replace` calldata written to a ceremony record; NO unpause is pre-authorised — and the direct path does not unpause either,
> since either could lift an unrelated emergency pause raised meanwhile;
> then `record()` reconciles the artifact only once the chain reports a new
> holder bound — and the DIRECT path reconciles the same way, leaving a
> record for `record()` instead of writing the artifact from its own
> simulated read, review r9). `DeployRewardCustodyHolder.s.sol` (the
> live-chain initial bind) has the same direct / `stage()` / `record()`
> shape through a shared ceremony base, and `redeploy-testnet-inplace.sh` carries
> `ARMED_FRESH_PAID_TOTAL_<PREFIX>` / `ARMED_FRESH_REBASE_NO_HISTORY_<PREFIX>`
> per chain with the seed's preflight, and that preflight reads the EXISTING
> paid counter of every not-yet-rebased chain, refusing one over the pool cap
> before any broadcast (review r15) and the seed's resulting counter likewise;
> the wrapper simulates every selected chain's refresh end to end before the
> first broadcast on any chain — a per-chain validation at simulation time,
> not a cross-chain guarantee; a later state change refuses that chain before
> it sends, with earlier chains complete, and the run names the rerun (review
> r19) — every artifact write refusing a dry run at one gate inside the
> artifact library, with `record()`'s one reconciliation write the sole
> exception — a dedicated writer for that field, not an environment switch
> (review r19, r21),
> and classifies the bound-holder / artifact relation up front by the one rule
> the post-refresh bind step applies (review r16). An NFT that reached a holder
> — a non-safe ERC-721 transfer, or delivery to the predicted address before
> construction; a constructed holder refuses safe transfers — is recoverable
> to the treasury from any registered holder (review r16), a single-token
> recovery reported only once the treasury reads as the owner (review r17); a
> pending record is accepted by the pre-flight only after the ceremony script's
> own validation, and a direct run's record names the block it was PREPARED
> against, never an inclusion block (review r17). Both paused ceremonies —
> the replacement and the rebase — require the MANUAL pause on chain; an
> auto-pause window does not qualify, and the in-place refresh proves or sets
> the manual flag before its migrations (review r18). The pre-flight's holder
> read fails closed on a transport failure, the loupe alone deciding "not
> routed" (review r18), and an unexecuted bind record over a holderless chain
> refuses before any broadcast (review r20). Every release from a holder,
> foreign assets included, verifies the holder's debit; a replacement record
> must name the artifact's current holder as its predecessor; and only a
> Detached refusal of the rebase is a deferral — an Unconfigured chain with
> history aborts paused (review r22). The bound holder's unattributed
> remainder has a disposition — an ADMIN sweep to the treasury under the
> manual pause, bounded by `held - attributed` so no row's custody is ever
> reachable — and a mid-broadcast failure is reported as a possibly partial
> refresh, never as "nothing sent" (review r23). The refresh pauses as its
> FIRST transaction and the pre-flight refuses a stated seed or total unless
> the chain is already manually paused, so a reconstructed figure is never
> stale behind a one-shot guard; a deferred rebase is decided from reads and
> never called into a refusal under broadcast (review r25). Every answer to a
> due migration, a no-history declaration included, requires the manual
> pause — read directly from the pause library's slot, so a manual pause
> beside a watcher window counts — and is pinned to a pause epoch the refresh
> re-verifies before its first transaction; the native sweep verifies the
> holder's debit like every other release (review r26). The pause epoch is
> the pause library's strictly monotonic transition count (a lift-and-reapply
> inside one block moves it where a timestamp would not), the OPERATOR states
> the epoch the answer was established at, and the rebase refuses a stale
> epoch ON CHAIN (`rebaseArmedFreshPaid(total, pauseEpoch)`); the pre-flight
> also checks the signer's ADMIN_ROLE wherever [4b] will bind, and a chain
> left paused is reported as such, never as ordinary completion (review r27);
> the first in-place rollout is two runs — facets only while the live pause
> code counts no transitions, then the migrations under a pause taken on the
> new code — and the completion report treats an unreadable pause slot or a
> live auto-pause window as not live (review r28). The legacy seed carries
> the pause epoch and requires the manual pause exactly as the rebase does;
> the refresh always sends pause() first (cuts protected by order; the
> on-chain cut gate is #2179); and a bootstrap run demands no migration
> answer (review r29 — the pinned NFT inbound that round also added was
> withdrawn at the post-cap review; the refusal below is normative). The
> refresh REMOVES the retired
> one-argument seed selector (a pinned retired-selector list, verified
> unrouted through the loupe), and the bootstrap run is described as
> everything but the two paid-side migrations (review r30). A Diamond that is
> its own treasury has every ERC-20 the sweeps deliver credited to its tracked
> treasury balance, and the ERC-721 sweep reads ownership before as well as
> after the release; the native AND the NFT sweeps refuse a
> Diamond-as-treasury destination (no claim or withdrawal path there), and a
> refresh that found the chain live restores service through
> `AdminFacet.unpauseIfPauseEpoch`, which refuses ON CHAIN unless the
> transition count shows nothing but the run's own pause — and a watcher's
> `autoPause` while the manual pause is in force is recorded as a transition
> rather than swallowed, so that refusal actually fires (post-cap review). Simulations neither create nor erase
> ceremony records. The row invariants are NOT pinned yet: with
> no writer in PR A they would be vacuous; they land with PR B's writers.

- The holder contract, its ledger and its lifecycle as above, plus its
  deployment-artifact key and `Deployment` field.
- (Retired in #2910 with the P1-b seeder; see the note in §5b.)
  `rebaseArmedFreshPaid(total)` — the paid-side importer §5b requires: ADMIN,
  paused, one-shot under its own guard, sets `paid = max(existing, total)` and
  on the canonical chain sets `received` to that same figure (the zero-headroom
  baseline, `received = paid`, never `received = 0`), and consumes
  `armedFreshPaidSeeded` so the additive P1-b seeder can never run after it.
  The reconstruction of `total` is the DEDUPLICATED sum of every genuine
  historical fresh outflow the vintage-blind ledger now charges — per-user
  payouts, historical expiry and forfeit absorptions, and the fresh portions
  of every historical non-recovery remittance and compensation dispatch
  (review r1) — with recovery redispatches excluded, and with the existing
  counter and any retirement watermark applied as a FLOOR, not added (review
  r2): 60 of payouts followed by a retirement at `paid = 100` imports 100,
  never 160. `max(existing, total)` is that floor in the call itself.
- `bootstrapRewardPool(H)` is NOT written and NOT cut: no deployment of this
  programme carries a provable provenance ledger, and §5b removes the selector
  for that deployment class outright.
- **`fundRewardPool` does NOT ship in PR A** (review r1): a funding writer
  cut before the payout paths read the holder would move tokens into custody
  no claim can spend while incrementing `received`, and the later rebase's
  `received = paid` would strand that deposit. The writer lands with PR B's
  cutover, behind the same activation.
- **The recovery custody does NOT switch in PR A either** — see PR B, where
  the switch is preceded by the migration it needs.
- Registration: every site in CLAUDE.md's "When you add a facet" table — the
  seven ALWAYS-required locations (`DeployDiamond.s.sol` including its
  `Deployments.writeFacet` line, `RefreshAllFacetsInPlace.s.sol`,
  `DiamondFacetNames.sol`, `SelectorCoverageTest`, `HelperTest.sol`,
  `SetupTest.t.sol`, and the `Deployment` type in
  `packages/contracts/src/deployments.ts`) plus, because the app consumes the
  new facet's ABI, the conditional PAIR `exportFrontendAbis.sh` and the
  `abis/index.ts` barrel (review r1 corrected a shortened list here).
- Storage: every new field is APPENDED after `rewardRoleConfigured`, the
  current tail of `LibVaipakam.Storage` — never inserted — per the #2092 rule.

**Slice 4 PR B — the custody cutover and the canonical column. One
deploy, one paused ceremony per chain; role changes frozen from here until
PR C.**

> **LANDED — PR #2182-follow-on (slice 4 PR B).** The cutover is behind a
> per-chain ACTIVATION rather than switched at the facet cut:
> `RewardCustodyFacet.activateRewardCustody(pauseEpoch, writeDownMirrorGap)`
> (ADMIN, the MANUAL pause, epoch-pinned, one-shot) is the ceremony's
> "switch custody reads to the holder" step, and `LibRewardCustody.active`
> is the ONE role branch every read and debit consults. Only an ACTIVE
> role activates in this slice — a `Detached` chain is refused (review r1:
> its value-bearing receive ingresses do not yet refuse by role, so a
> delayed packet would relocate custody into rows a zero bound can never
> spend while the freeze blocks re-attachment; the intended-era ingress
> gates are PR C's, and Detached activation lands with them). The library's
> MUTATIONS are hosted on `RewardCustodyFacet` as Diamond-internal entry
> points (`custodyRelocateToRow`, `custodyMove`,
> `custodyRelocateFreshIngress`, `custodyUncreditFresh`,
> `custodyReleaseFromRow`, `custodyPayoutToWallet`,
> `custodyDrawForTransport`; `msg.sender == address(this)` only, not
> `nonReentrant` — each runs inside a caller's guarded frame, as the vault
> credit does) and every other facet reaches them through a thin self-call
> with a memory-safe revert bubble: inlining the implementation pushed the
> two remittance facets and `LoanFacet` (the notification-fee door into the
> bucket) over EIP-170, and pulling the shared un-annotated revert bubbler
> into `RewardClaimFacet` cost it its viaIR memory guard. Reads stay inline — an `Unconfigured`
> deployment can never activate, which is what keeps its column frozen at
> Diamond custody. Why a flag: a code-level switch would have every
> active-role gate read empty rows between the refresh and the ceremony
> that reconciles the rows; the flag makes that window a defined state
> (today's behaviour, fail-closed on the delivered bound) and gives a fresh
> deployment the same ceremony as a live one (PR A's "behind the same
> activation"). Activation refuses unless every reconcilable figure IS
> backed by its row — recycled = `recycleBucket`, recovery = `recovered −
> redispatched`, overage = `strandedReturnOverage`, live-fresh = the
> mirror's `received − paid` (a canonical chain: `received == paid` and an
> empty live row) — with equality, so a row above its figure refuses too.
> The two executable forms of the bootstrap disposition are the writers
> `fundRewardCustodyRow` (custody-only replacement funding from the
> signer, any of the four rows, bounded by `figure − row`) and
> `relocateRewardCustodyRow` (historical inventory out of the Diamond's
> balance, measured at both ends, bounded the same way, NEVER the live row
> — history is not money; the provenance proof is the ceremony record's,
> not the contract's); the write-down form for a mirror's gap is the
> activation's flag (`received := paid + liveRow`). The RESTITUTION row
> has its two dispositions from the start (review r1 — a row with no exit
> would strand every deficit-covering credit):
> `releaseRestitutionAsPaidCorrection(amount, dispositionId)` for an
> evidenced accounting error — `paid` falls by `amount` and only the
> headroom that reappears (the bound after minus before, never `amount`
> itself while a deficit is still open) moves restitution → live, refused
> if restitution cannot cover it — and
> `releaseRestitutionToTreasury(amount, dispositionId)` for a genuine
> deficit, `paid` retained, no headroom created. A demotion of a
> provisional compensation unwinds the WHOLE credit still in the holder —
> live first, then restitution — back to the Diamond where the stranded
> reservation describes it (review r1). `VPFITokenFacet.setVPFIToken`
> refuses a rotation while any row is funded or the holder still holds
> the old token (review r1): the rows are denominated in the configured
> token, so the rotation runbook's drain is now a rule. `fundRewardPool(amount)`
> is the registered writer: ADMIN, activated, an active role, the transfer
> delta-checked against the HOLDER, `received` credited in the same act
> under the §5c deficit split (restitution first, the excess live), the
> result capped at the pool's lifetime cap. `deliveredFreshBound` takes the
> canonical answer and `chargeDeliveredFresh` writes on Canonical. The
> gates read `LibVpfiRecycle.freshBackingRoom` (the live row when active;
> `backingPosition` keeps its meaning and, when active, subtracts only the
> Diamond-side stranded reservation); `_entryExecutableNow` tests the live
> and recycled rows; the payout is one two-row debit —
> `VaultFactoryFacet.vaultCreditFromRewardCustodyERC20` runs debit,
> release, record and rollup in one revert-isolated frame, the wallet
> fallback releases from the holder; an absorption is live → recycled in
> place; the three non-reward inflows and every relocated-custody credit
> RELOCATE into the recycled row; the repatriation surplus primitive moves
> its tokens itself. Transports: `dispatchRemitTail` takes a
> `TransportDraw{source, fresh, recycled}` — `Live` is charged against the
> delivered ledger by its fresh share BEFORE anything is approved and
> leaves the live and recycled rows; `Recovery` leaves the recovery row,
> uncharged; the `bool fromRecovery` is gone. Ingresses on an activated
> deployment: the mirror's counted fresh share and its compensation credit
> relocate under the deficit split, a demotion unwinds through the seam
> (the live row's remainder released back beside the Diamond-side
> reservation), the stranded return relocates into recovery and overage,
> the claw is recovery → overage in place, the recovery ceremony's fresh
> inflow relocates into recovery. The overage row's disposition is
> `releaseRewardCustodyOverage` (treasury only, the position retired by
> the same amount). The freeze is `rewardRoleChangesFrozen`, armed by the
> first row credit or the activation, refused by both role setters on an
> EFFECTIVE change with the two roles named, plus the permanent
> direct-rebind refusals on `setBaseChainId` (non-zero → different
> non-zero) and `setBaseRewardDeployment` (a mirror, against the last
> non-zero era); PR C clears it. The ceremony script is
> `ActivateRewardCustody.s.sol` (direct / stage / check / record on the
> shared base; one answer per non-zero figure, refuse-to-default;
> `record()` keeps a durable `reward-custody-activated.json` and writes no
> artifact field — activation is chain state), and the multi-chain
> wrapper's step [4c] reports every unactivated chain as not ordinary
> completion and runs the ceremony only when opted in per chain.
> **Deliberately NOT in PR B, each stated here so it is not read as
> forgotten:** the uncounted remainder of a delivery, the quarantined
> compensation reservation and a pre-attribution stranded return stay
> Diamond-side, as today — their protection into the `Unclassified` row
> is the cutover PR's UNCLASSIFIED ingress attribution; era rows are PR
> C's; the Diamond-side balance-attribution invariant is #2141's (its own
> text sequences it after slice 4). The
> public backing snapshot is versioned (review r1):
> `RewardCustodyFacet.getRecycleBackingSnapshotV2` returns the legacy eight
> fields unchanged plus the activation flag and the holder's balance and
> attributed total, the legacy lens keeps its shape and documents that on an
> activated deployment its relation no longer holds by design, and
> `ops/mesh-watcher` reads V2 and ONLY V2 (review r3 — a chain not yet
> carrying it is reported as a coverage gap that names the cut, never
> judged by the legacy tuple) and alarms on `holderBalance ≥
> holderAttributed` and `vpfiBalance ≥ strandedRecoveryReserved` there,
> both exact, instead of the legacy
> relation. The staged ceremony record carries one executable calldata per
> non-zero answer, and `record()` verifies the holder, the role, the
> activation and a claimed write-down against live state before promoting
> the record, filing the confirmed figures beside the staged intent under
> their own names (review r1). The wrapper resolves every activation answer
> per chain, suffixed with the chain's prefix (review r1). Review r2: the
> bootstrap writers refuse a role that cannot activate in this slice
> (`RewardCustodyBootstrapRequiresActiveRole`), the ceremony pre-flight
> mirrors the canonical recovery-arming prerequisite before anything is
> sent, and the watcher treated a missing V2 as UNKNOWN unless the
> activation flag itself (or the custody facet's absence) established
> non-activation. Review r3: every bootstrap write refuses before the
> paid-side rebase (`RewardCustodyBootstrapRequiresRebase` — the rebase
> only ever RAISES `paid`, so a live row credited to the pre-rebase gap
> would be left above the figure the activation demands, which nothing
> before the activation can debit); a THIRD bootstrap form,
> `releaseRewardCustodyRow` (holder → the Diamond's own balance and
> nowhere else, bounded by `row − figure`, every bootstrap row, never
> below the figure, closed by the activation), is the exit for a row a
> moved figure left over-backed — the CLASS, not one mover: the rebase,
> and any payout, redispatch or surplus debit a lifted pause lets through
> between the credits and the activation; the watcher reads ONLY V2 and
> reports a missing one as a coverage gap naming the cut, because the
> activation flag lives on the same facet as V2 and so a "facet absent"
> probe could never distinguish a never-installed facet from one removed
> after activation — the legacy fallback is gone; and both holder-side
> relations are exact, with no tolerance (the bucket, the one rounding
> source the tolerance absorbs, is the holder's on an activated chain).
> Review r4: activation and every bootstrap write require the COMPLETE-CUT
> RECORD to be current — `stampRewardCustodyCutover` (ADMIN, manual
> pause) writes this tree's custody protocol version
> (`LibRewardCustody.CUTOVER_VERSION`) and the hash of the ROUTING (every
> facet address the loupe holds with the selectors it serves, both
> sorted), and is called only by
> the two complete-cut paths after their last cut: `DeployDiamond` after
> its routing verification and `RefreshAllFacetsInPlace` after its last
> cut and migration, both under the pause the cut ran under.
> `RewardCustodyActivationRequiresCutover` names the four values. A
> custody facet cut alone, a curated partial refresh before or after the
> record, or a record from an older tree all refuse until the complete
> refresh runs again — the ledger figures say nothing about which facets
> are routed, and stale consumers would never debit a funded holder. The
> record is the refresh's completion attestation bound to the set it
> installed, not an on-chain proof of every facet's bytecode; that its cut
> IS complete is `RefreshScriptFacetParityTest`'s pin. The ceremony
> pre-flight mirrors the gate, and `stage()` / `run()` refuse an artifact
> VPFI token that is not the Diamond's configured one (`getVPFIToken`),
> so an approval is never serialised against a rotated-away token.
> Review r5: the record hashes the ROUTING, not the facet-address set — a
> Remove of one selector from a facet that keeps others leaves the loupe's
> address list unchanged and would have let activation proceed with a
> required claim, sweep or transport seam unrouted (a cut counter in the
> cut facet was considered and rejected: `DiamondCutFacet` is
> constructor-installed and never refreshed, so a counter there would not
> be live on any existing chain); and the expiry clock's transfer test is
> ONE function with its view mirror, `_claimTransferable` (the holder's
> live and recycled rows when active, the Diamond's balance otherwise) —
> the authoritative `sweepExpiredEntry` had kept the Diamond-balance test,
> so on an activated chain with funds only in the holder no entry's clock
> ever started.
> The two holder invariants, the
> recycled-row and live-row identities and the untouched Diamond balance
> are pinned by `RewardCustodyInvariant`; the design's test list is
> `RewardCustodyCutoverTest`.

> **LANDED — closure 2's cutover apparatus, PR 1 of 2 (the ingress half).**
> The "second PR (the cutover apparatus)" this section sequences after PR B
> lands as TWO PRs, at the seam the apparatus itself has: PR 1 is what
> every packet needs AT INGRESS and changes no ledger arithmetic; PR 2 is
> the legacy reconciliation epoch that reads what PR 1 recorded. PR 1:
> **(a) the UNCLASSIFIED ingress attribution** — on an ACTIVATED
> deployment the three untyped arrivals PR B left Diamond-side are
> protected into the holder's `Unclassified` row the moment they land
> (§5c, "an untyped arrival is PROTECTED AT INGRESS"): the uncounted
> remainder of a delivery (`freshLooking − counted`), a quarantined
> compensation (the whole quarantined amount; a demotion re-attributes the
> credit's remainder IN-HOLDER, live then restitution, into the row —
> `uncreditFreshInHolder` replaced the Diamond-releasing unwind), and a
> stranded return (or a ceremony inflow) for a receipt that predates
> recovery attribution. The row is auditable like every other: it equals
> `rewardCustodyUnclassifiedUncounted + rewardCustodyUnclassifiedReturned`
> (pinned by `RewardCustodyInvariant`), and `strandedRecoveryReservedHeld`
> (the part of the reservation the holder backs, kept per record in
> `StrandedRecovery.held`, beside the record's own packet binding so the
> return steps down the packet it came from) is netted out of the Diamond's backing position
> and out of both backing snapshots' reservation field, so `vpfiBalance ≥
> reservation` stays the exact Diamond-side relation with no shape change.
> The R4 return draws a record's held part from the row and the rest — a
> quarantine that predates the activation — from the Diamond, as before.
> **(b) the ingress stamp** — `ICrossChainMessageRecipient.onCrossChainMessage`
> gains `transportMessageId` (one interface version: the CCIP adapter, the
> four recipients and the buyback receiver are upgraded together, each by
> the generation probe the refresh script already used for the reward
> recipients — the adapter and the buyback receiver gained one, each
> resolved LIVE-config-first like every other probe: the Diamond's
> registered buyback receiver, and the adapter every live satellite names
> as its messenger, with the artifact's address second), the three
> value-bearing Diamond ingresses gain it too, and the Diamond records
> every reward-budget packet — a delivery, a compensation, a stranded
> return, the fresh share of a pre-attribution ceremony inflow; NOT the
> planned-surplus repatriation return, a ceremony inflow for an attributed
> receipt, or any recycled ceremony inflow (#2204) — under
> `keccak256(sourceChainId, transportMessageId)` — or,
> for a transport without an id, a per-source sequence the authenticated
> ingress allocates itself — a replayed stamp refuses whole
> (`IngressPacketReplayed`), a second packet for a receipt already
> delivered refuses whole too (`IngressReceiptAlreadyDelivered`: a receipt
> is delivered once, which is what keeps every receipt-keyed figure
> describing one packet), the receipt bound to the stamp, the
> record carrying what landed and what the packet still holds in the row.
> The receipt itself is now written by that record (the custody facet),
> which is also how the remittance facet stayed under EIP-170. **(c) the
> migration mode** — the design's argued option (§5c, "a whenNotPaused
> exemption gets this free"): the value-bearing receive ingresses
> (`onRewardBudgetReceived`, `onCompensationBudgetReceived`,
> `onStrandedReturnReceived`, `onRepatriationReturnReceived`) are no
> longer `whenNotPaused`, so under the manual pause every reward consumer
> is refused while a packet in flight still lands and is protected; the
> pause boundary the expiry predicates already stamp keeps the frozen
> interval uncredited, and the receivers' own guardian pause remains the
> edge lever. No new flag enters the expiry predicates. **(d)** the
> activation ceremony's pre-flight mirrors the holder-wide check (readable
> balance covering every attribution; review of #2193). The refresh
> script Removes the retired 8-arg budget, 12-arg compensation and 8-arg
> stranded-return selectors and `custodyUncreditFresh` where routed, and
> `RewardRemittanceLensFacet` gains `getIngressPacket` and
> `getUnclassifiedPosition`. **Deliberately in PR 2, not here:** the
> three-bound classification entries with their cumulative component
> counters and the combined exit bound, the reclassification operation
> with live-queue FIFO spent-ness, the netted bootstrap envelope and its
> pause/reconcile/import/unpause ceremony (with the recycled-bucket
> reconciliation verdict), and the transport epochs PR C depends on — the
> classification EXITS of the `Unclassified` row, in-holder under the
> deficit split, are PR 2's; PR 1 gives it only the R4 return exit.
>
> **Superseded in part (#2910).** The third untyped arrival is retired: a
> stranded return or ceremony inflow for a receipt that predates recovery
> attribution exists only on a Diamond upgraded in place, and every chain is
> a fresh deploy (owner decision O1 = A). The row now holds delivery
> remainders and quarantined compensation only, and equals
> `rewardCustodyUnclassifiedUncounted`; the returned figure's slot is
> retired in place.

> **LANDED — closure 2's cutover apparatus, PR 2 of 2 (the legacy
> reconciliation epoch).** A new facet, `RewardReconciliationFacet`, hosts
> the three entries (ADMIN, manual pause, activated): **(a) the
> classification entry** — a packet's untyped remainder leaves the
> `Unclassified` row for fresh (under the deficit split: the absorbed
> portion to restitution, the excess to live), recycled (the bucket credited
> as relocated custody) or both, IN-HOLDER, with the row's figure, the
> global uncounted aggregate and the packet's own figures stepping down
> exactly; cumulative per component; a rounding residual stays in the row;
> a packet whose receipt still carries a live stranded record refuses.
> **(b) the reclassification** — attribution moves between the two sides of
> an already-classified entry, its total unchanged, bounded by what is
> UNSPENT under the live-queue FIFO; unspent credit moves WITH its tokens
> (fresh → recycled from the live row only — restitution custody is not a
> correction's to move; recycled → fresh bounded by the uncommitted bucket),
> spent credit moves as an inherited debit (`received` and `paid` together;
> the destination's consumption rising — never replacement capital, an
> authenticated ledger inherits it). **(c) the envelope import** — the
> pre-stamp inventory as one netted aggregate every figure of which is read
> on chain at the import, resolved whole and once (relocated measured,
> replacement-funded delta-checked, or written down) and entered into the
> same log, so the snapshot-keyed error path IS the packet reclassification.
> *(Superseded for (c), #2910: the envelope import is retired. Every chain
> reaches this build by a fresh deploy, which has no pre-stamp inventory,
> and the ingress now refuses any delivery whose fresh and recycled figures
> do not add up to what arrived, on both paths, so nothing ever enters the
> uncounted aggregate without a packet to classify it. Its storage keeps its
> place, renamed retired.)*
> Four things the landed shape settles differently from this section's
> pre-PR-1 prose, each stated so it is not re-argued: **(1) the aggregate
> wire bound is STRUCTURAL.** PR 1 protects exactly a packet's untyped part
> into the row and keeps its per-packet remainder, so an entry can never
> classify beyond what the packet put into the row — the third bound of
> "three bounds, not two" is enforced by custody rather than by a check;
> and the fresh side of a split is bounded by EVIDENCE, as this section's
> privileged-direction rule states (L4436-4450) and as landed: a packet's
> classified fresh never exceeds its AUTHENTICATED fresh figure, which no
> administrator writes — the transport-carried attestation of the source
> chain's own recorded split is its writer and lands with the transport
> epochs, so until then the figure is zero and an untyped packet
> classifies recycled or stays where it is; the correction toward fresh is
> the same door and takes the same bound, cumulatively over the packet's
> entries; the envelope, whose history has no evidence source, relocates
> as recycled only, its fresh side exactly what was replacement-funded
> (delta-checked) and bounded by it. The operator-stated component caps an
> earlier landed shape carried — "fixed by the first entry, restated
> after" — validated an entry against the operator's own reconstruction
> and nothing else (Codex #2206 r3, P1: a self-declared cap is not
> evidence), and are gone. **(2) Spent-ness is RECORDED at the row
> primitive; the queue is the classified set.** This section derives
> spent-ness from monotone outflow counters against per-entry prefixes.
> Rounds 1 and 2 on the landed PR showed that a positional form needs every
> writer of the pool to be position-aware — the deficit split sends part of
> a credit to restitution (not live backing), a demotion removes a
> delivery's credit again, the paid-correction and the restore move the
> headroom aggregates — and each unaware writer is a phantom position; the
> round-3 form read the pool as it stood instead, and round 4 showed what
> that costs: a later credit un-spent an earlier entry, and a refill was
> consumed twice (Codex #2206 r4, two P1s). The landed form keeps what each
> was right about. Spent-ness is RECORDED, never read from a balance, and
> recorded INTO the entry's own record (Codex #2206 r5: per-side totals
> distributed by prefix put a consumption on the entry whose credit had
> left by repatriation — kind cannot be attributed from aggregates). Each
> side's queue is one record per entry AT THE ENTRY'S OWN LOG INDEX — the
> classification order this section fixes; round 5 appended corrected
> credit at the tail, which re-ordered it (Codex #2206 r6 P1) — with a
> FRONTIER that a correction moves back to any entry it frees. Every
> outflow of a pool passes through that pool's own debit primitive — the
> live and restitution rows' `LibRewardCustody.debit` / `move`; the bucket
> ledger's `consume` and `debitRepatriationSurplus`, the recycled row
> following the ledger — and that primitive records what the outflow took
> of the queue (one take: the pool's other backing consumed first, never
> more than the records still hold) in the totals at once and INTO the
> records at the frontier, earliest first, with its kind, by a walk BOUNDED
> per hot outflow (`QUEUE_WALK_STEPS`), the rest left pending in order
> (Codex #2206 r6 P1: an unbounded skip over exhausted entries could wedge
> a payout): anyone may advance a queue, a correction requires it drained,
> and an operator path (a remit's consumption, a surplus repatriation)
> completes its own walk. The walks live in the reconciliation facet behind
> Diamond-internal entries the primitives reach only when something is
> queued. So no writer of a pool has to know about the queue (the round-2
> point), nothing a later credit does can rewrite what an outflow already
> took (this section's monotone-FIFO point), and which entry a consumption
> or a repatriation took from is known, not inferred. Per pool: the live
> row's outflows spend the fresh queue, and are PAID where the fresh ledger
> charges them (a payout, a transport, an absorption; the demotion's unwind
> into `Unclassified` is spent, never paid); the bucket ledger's two debits
> spend the recycled queue (`consume` writes consumption, a surplus
> repatriation spent only); the restitution row's outflows RELEASE the
> absorbed records, each released part re-entering the entry's own fresh
> record (free when the paid-correction moved the custody to live; spent
> and paid when the deficit was paid with it), so a later restitution
> credit re-absorbs nothing (Codex #2206 r4). A remit's reservation is told
> EXACTLY which records its take wrote and by how much (an operator path
> writes down whatever backlog stands before its own take, so the notes are
> its own — a range could span a backlog drained ahead of it or an exhausted
> record another take had charged, Codex #2206 r7), and its release
> reverses exactly that on exactly those records: the recycled charge
> first, then what a correction had meanwhile moved to the entry's fresh
> record as an inherited debit — that inheritance is UNDONE: the units
> return to the recycled record, spent and uncharged (stranded like the
> rest of the take; a later correction can never inherit a payout that
> never happened), the fresh ledger's `received` and `paid` fall together
> (no headroom), and the bucket's payout figure takes the consumption back
> as a reattribution, so the release then gives up the remit's WHOLE sent
> share and the stranded figure carries the full physical loss the
> coverage relation must see (Codex #2206 r6, r7, r9 — stranding the part
> on the fresh side instead left the coverage allowance short by exactly
> it, on a commitment restored in full to the recycled side). The
> bucket-composition identity has ONE implementation,
> `LibVpfiRecycle.compositionSides` — credited + relocated + reattributed-in
> = bucket + paid-out + stranded + repatriated-out + reattributed-out —
> which the one-time stranded seed's completion reads, so a correction
> landing before that ceremony completes no longer blocks the backfill
> (r9); the mesh watcher restates it with the same two terms. The fresh
> view answers only an era that exists (r9). What each queue's pending
> takes still hold is a counter the
> outflow adds to and the walk subtracts from, never a scan of the backlog
> (Codex #2206 r7). An inherited debit arrives
> spent and charged; only spent credit the side's ledger charged — fresh
> `paid`; recycled consumption — is inheritable by the other side; and
> unspent credit moves with its tokens only up to what the pool holds
> beyond its commitments (the live row net of the outstanding fresh
> commitments; the uncommitted bucket — Codex #2206 r6).
> Of a partly spent entry the UNSPENT part is corrected first, with its
> tokens, and only what the corrected credit can no longer cover moves as
> the debit — the order that reproduces the ledger a correct-at-ingress
> split would have produced (L4028-4032): ten fresh with five paid, two
> corrected to recycled, is eight fresh with the same five paid and two
> unspent in the bucket, exactly as 8/2 at ingress would have settled; this
> section's "spent attribution first" is the FIFO attribution of spent-ness
> among the entries (L4249), not a move order (Codex #2206 r3). The
> correction adjusts the queues and the recorded figures BEFORE it moves
> tokens, so its own move records nothing; a packet-backed entry's
> correction moves the packet's component counters with it, so the
> cumulative its evidence bounds stays current. The bucket's derived
> absorption floor nets the two reattribution cumulatives exactly as it
> nets relocated custody, so a correction on an unseeded Diamond reports no
> absorption it did not make.
> **(3) One era.** No era registry
> exists yet; every entry keys era 0 and PR C's backfill assigns real ids.
> **(4) Transport epochs are NOT here.** PR 1's note listed them as PR 2's;
> they are a PR of their own, before PR C: the non-splittable trio ("doing
> (2) without (1) and (3)") does not include them, their consumable read
> (`transportEpoch(target) → eraBalance → liveHeadroom`) needs PR C's era
> balances as its middle term, and shipping the balance without its debit
> path is exactly what §3 calls stranding with better bookkeeping. The
> packet-keyed transport leg counters land with the epoch that produces
> them; the fourth door is already counted (`disposed`, written by the R4
> return). The bucket's composition identity gains two terms
> (`recycleReattributedIn/OutCumulative`); the pre-activation
> recycled-bucket verdict (L4413-4422 of the pre-PR-1 text) was discharged by
> PR B's activation gate, and the envelope's recycled share takes the
> slice-0 disposition family here. The epoch has no finalization; the two
> owner-only dispositions (an imported-gap shortfall, an undrainable lane)
> are escalated, not decided. **(5) PR 1 and PR 2 are one layout era.**
> PR 2 appends a packet's reconciliation figures (`protectedCumulative`
> and the exits) to the struct PR 1 introduced; a packet recorded under
> PR 1's code alone would hold `unclassified` with no cumulative behind
> it. No deployment carries PR 1's code — `ingressPackets` first shipped on
> `main` with #2198 (2026-09-14) and the newest deployment artifact
> predates it (base-sepolia, 2026-06-30) — and PR 2 lands before any
> refresh, so every packet ever recorded on a refreshed chain is recorded
> with both figures in the same statement. PR 1's commit is not a
> deployable era on its own (Codex #2206 r3).

- **Role-branched custody, so the frozen column stays frozen** (review r1):
  every custody read and debit below is branched on `LibVaipakam.rewardRole`.
  `Canonical` and `Mirror` read and debit the holder; **`Unconfigured` keeps
  today's Diamond-custody path unchanged** — its gates read the shared balance
  as they do now and its claims debit the Diamond — because the two live
  Unconfigured deployments have no holder allocation and no migration
  ceremony, and a universal switch would fail their schedule-funded rewards
  while the matrix said their column was frozen. `Detached` reads the holder
  (its live bound is zero; its era rows are consumable under PR C).
- `deliveredFreshBound`: `Canonical` → `received − paid` (saturating);
  `Unconfigured` stays `max`; `Detached` stays 0; `Mirror` unchanged.
  `chargeDeliveredFresh` charges on Canonical as well as Mirror. Rows 1, 5,
  12 and 13 take their canonical answers from the matrix; the aggregate
  vintage-blind measurement #2151 installed already serves row 13, only the
  `max` short-circuit goes.
- `fundRewardPool(amount)` — registered writer 1 of 3 — ships here: ADMIN,
  transfers `amount` from the caller INTO THE HOLDER, delta-checked against
  the holder's balance, credits the live-fresh row and `received` in the same
  act, **and requires an active role — `Canonical` or `Mirror`** (review r1):
  funding while `Detached` would credit headroom a zero bound cannot consume
  and strand the allocation across the next transition. **And it applies the
  deficit split of §5c like every token ingress** (review r2): on an active
  role with `paid > received`, the deficit-covering portion of `amount` lands
  in RESTITUTION and only the excess is allocated to LIVE FRESH — crediting
  the whole amount to the live row would close the deficit with tokens no
  headroom backs and strand them at the next transition.
- **A separate reward-funding-room helper for the gates; `backingPosition`
  keeps its meaning** (review r1). `LibVpfiRecycle.backingPosition` also feeds
  the lens's public backing metric, whose first result is documented as the
  Diamond's live VPFI balance, and it takes no consumer argument. So the
  reward gates (`RewardClaimFacet`, both sweeps, `_entryExecutableNow`) move to
  a new helper that returns the calling consumer's ELIGIBLE holder attribution
  (its live row, plus era and transport rows once PR C and the cutover PR
  exist), and `InteractionRewardBackingShort` is raised against that figure;
  the lens is versioned to expose Diamond custody and each holder row
  separately rather than silently redefining its first result.
- **One atomic two-row payout** (review r1): `_deliverReward` calls a holder
  payout carrying explicit FRESH and RECYCLED amounts to the resolved
  destination, debiting the live-fresh and recycled rows by exactly their
  components; `LibVpfiRecycle.consume` becomes the ledger-side counterpart of
  the recycled debit and moves no tokens itself. **The holder debit and the
  vault credit execute inside the same revert-isolated self-call** the vault
  route already uses (review r1): a holder-sourced sibling of
  `VaultFactoryFacet.vaultCreditFromDiamondERC20` performs debit, transfer,
  tracked-balance record and tier rollup in one frame, so a late failure
  rolls the whole leg back before the wallet fallback pays — and a test
  injects a failure after the token movement and proves exactly one
  destination is paid.
- An absorption (`absorbRewardFresh`) is an IN-HOLDER transfer, fresh row →
  recycled row, moving no tokens; the repatriation surplus debits the recycled
  row.
- **Transports: an authenticated custody SOURCE through the shared tail**
  (review r1). `dispatchRemitTail` takes the source as an argument: the
  ordinary remittance and the non-recovery manual / supplemental dispatches
  pull the fresh share from LIVE FRESH and the recycled share from RECYCLED,
  reject against `received − paid` before approving or transferring (the
  existing check at `RewardRemittanceFacet` line 535 is the 69M schedule, a
  different bound) and charge the same amount atomically after the send; the
  `…FromRecovery` variants name RECOVERY as their source, pull only from that
  row, and stay exempt from the delivered charge (their original outflow was
  charged).
- **The recovery custody switch, with its migration** (review r1). The
  stranded-return ingress is `RewardCompensationDispatchFacet.onStrandedReturnReceived`
  (not `RepatriationFacet`, whose `onRepatriationReturnReceived` is the Mode-A
  return that credits RECYCLED custody — corrected from the first draft).
  From this PR it credits the holder's RECOVERY row with the
  entitlement-bounded portion only, and any excess over the receipt's
  remaining entitlement goes to a distinct protected OVERAGE row that keeps
  `strandedReturnOverage`'s operator-visible accounting and gets its own
  disposition path — overage is never uncharged redispatch capacity. Before
  the debit source switches, the ceremony reads
  `rewardBudgetRecovered − rewardBudgetRedispatched` and `strandedReturnOverage`
  on the chain: zero on both is recorded as a verified-zero position; anything
  else is relocated from the Diamond into the matching row under the
  provenance-or-replacement rule of slice 0, paused, before the pointer moves.
- **The recycled custody switch, with its bootstrap.** `recycleBucket` becomes
  an attribution over the holder's RECYCLED row, preceded by the paused
  bootstrap reconciliation §5c requires (provenance proven, replacement
  funded, or written down). On every deployed chain `getRecycleBucket()` reads
  zero (verified live 2026-09-12), so the reconciliation certifies a zero row
  and moves nothing; the ceremony is still executed and recorded.
- **Role and SOURCE changes freeze here** (review r1, r2): from PR B's deploy
  until PR C's backfill is finalized, every EFFECTIVE role change is refused
  by both role setters (`setBaseChainId`, `setIsCanonicalRewardChain`) with a
  named revert — and so is every change of a Mirror's authenticated funding
  identity that leaves the role unchanged: `setBaseChainId(A → B)` and
  `setBaseRewardDeployment(A → B)`. §5c requires a source change to pass
  through `Detached` (the old residual must retire and delayed packets from
  A must not be attributed to B); direct rebinding to a different retained
  source is prohibited permanently, not only during the freeze.
  Between the two PRs `_retireDeliveredResidualOnRoleChange` could only level
  `paid` to `received` and could not re-key a holder allocation, so a
  transition would orphan funded custody or re-expose a stale residual after
  reattachment. PR C clears the freeze as the last step of its finalization.
- The migration ceremony per deployment, for BOTH active roles (review r2 —
  the first draft covered Canonical only while the same deploy switches every
  Mirror to holder custody). Canonical (Base Sepolia first): pause →
  recovery/overage and recycled reconciliations above → VERIFY the paid-side
  (since #2910 the rebase and its guard are gone, so only `received == paid`
  is verified; the rest of this step is the pre-#2910 record)
  baseline PR A already installed (`armedFreshPaidRebased()` true and
  `received == paid` through `armedFreshLedger()`; review r7 — a fresh
  deploy consumes the one-shot at deploy and an active-role in-place refresh
  runs it itself, so calling `rebaseArmedFreshPaid(P)` here would revert
  `ArmedFreshPaidAlreadyRebased`); the call itself is reserved for a chain
  whose refresh DEFERRED it (inactive role with history, now re-attached
  under the active role) → switch custody reads to the holder PR A bound →
  unpause → fund forward through `fundRewardPool`. Mirror: pause → the same
  recovery/overage and recycled reconciliations → read the historical
  `received − paid`: zero is recorded as a verified-zero position; a positive
  gap is dispositioned per §5c's mirror bootstrap rule with the two
  executable forms — a CUSTODY-ONLY holder credit (delta-checked, bounded by
  the recorded gap, touching no `received` counter) or an atomic write-down
  of the imported ledger figures to what the holder backs — so no Mirror
  binds the holder with ghost headroom or with previously funded claims
  refused → verify ROLE-BRANCHED (review r8): a Mirror does NOT require
  `received == paid` — its remaining `received − paid` is expected and must
  reconcile to the holder position just credited or written down (a
  custody-only credit changes no `received` counter) — while
  `armedFreshPaidRebased()` must be true, the deferred rebase having run
  under the now-active role if the refresh deferred it → switch custody
  reads to the holder PR A bound → unpause. No deployed Mirror carries a non-zero ledger
  today, so each ceremony is expected to record a verified zero; the rule is
  stated so the ceremony cannot be skipped on that expectation.
- Tests: a canonical claim is refused with nothing funded and pays once
  `fundRewardPool` lands; an Unconfigured deployment's claim path is
  byte-for-byte unchanged in behaviour (its fixture runs before and after);
  every non-recovery transport rejects beyond headroom and charges within it,
  recovery variants draw only from RECOVERY; a mixed claim debits both rows
  by their components; the failure-after-transfer test above; the two holder
  invariants and #2141's Diamond-balance attribution invariant under the
  existing handlers; the role setters revert while frozen.

**Closure 2's transport epochs — a PR family of their own, between the
cutover PRs and PR C (planned 2026-09-15, after cutover PR 2 landed as
#2206).**

> **Status:** implementation plan for the transport-epoch sub-system §5c
> specifies (the non-finalized, packet-backed funding for the legacy lane:
> the batch balances and their membership-filtered draws, the preparation
> and contested-allocation machinery, the batch-keyed pending remainder
> and its exits, the packet's transport leg counters, and the attested
> split that is the evidence writer the cutover's fresh rule waits for).
> Cutover PR 2's landed note (4) placed them here: not in the cutover
> (their consumable read needs an era term PR C defines, and a balance
> without its debit path is stranding with better bookkeeping) and not in
> PR C (whose receive-ingress validation consumes them). Every rule below
> is stated normatively in §5c; this note adds only the cut, the order, and
> the one question the cut puts to the owner. Nothing here changes a
> ratified decision.

*Why not one PR.* The sub-system is the largest single piece left in the
programme: a per-packet ledger with per-day indexes and cursors; a
deterministic per-day allocation pass that three settlement paths and the
executability predicate must run identically; staging with references,
deadlines, priority mode and cooldowns; a bonded exclusive challenger slot
with snapshot-verified, paginated plans and an active-root switch; a new
wire version with a compact admission for oversize packets; and the
attested split. Each of those has a different blast radius and a different
deployment consequence, and the two contract PRs this programme has
already carried through review (#2070 at 33 rounds, #2206 at 10) show that
review converges per mechanism, not per PR — a single PR carrying all of
them would spend its round budget before its last mechanism had been read.

*The alternatives considered.* **(A) One PR** — rejected for the reason
above, and because nothing in it is deployable before all of it is
reviewed. **(B) Two PRs: the attested split first, then everything else**
— the first half is right (below) but the second half is (A) again, minus
one small piece. **(C) Four PRs, in the order their dependencies fall** —
chosen, with the one question it raises put to the owner at the end.

**Transport epochs PR 3a — the attested split (the evidence writer), and
the day-list commitment at ingress.** Deployable on its own and DARK: no
ledger arithmetic changes, no classification outcome changes.

- The cutover's fresh rule (§5c; landed in #2206 round 3) bounds a
  packet's classified fresh by `IngressPacket.freshAuthenticated`, which
  today nothing but a test writer sets: on a live mirror an old-wire
  packet's protected remainder can be classified recycled only. The d5
  wire already carries the split (`recycledShare`, fresh being the
  declared remainder) and is credited typed at ingress, so the evidence is
  missing for the two older wire shapes — and for ONE of them the
  canonical chain holds it: a d2 packet names its `remitId` and
  `remitter`, creates a receipt, and has a reservation whose `fresh` and
  `recycled` figures are the source's own record. The pre-d2 legacy shape
  carries neither identity, creates no receipt and has no reservation, so
  no attestation can ever reach it (review r1): its fresh component stays
  permanently unauthenticated, and its remainder classifies recycled only
  or leaves untyped through the dispositions §5c gives an untyped batch
  remainder. The attestation is a d2 mechanism.
- A new canonical→mirror message kind, the SPLIT ATTESTATION:
  `(kind, remitter, remitId, fresh, recycled)`, read from the reservation's
  recorded split by a send entry on the canonical chain (permissionless —
  the figures are the chain's own record, the entry only carries them),
  received under the transport's authentication on the mirror, resolving
  the packet through the receipt the delivery created
  (`receivedRemits[keccak(remitter, remitId)].packetHash`), and persisting
  BOTH attested component caps on the packet, scaled to what actually
  landed by the same proportional flooring the d5 receiver applies —
  `freshAttested = ⌊fresh · actualReceived / (fresh + recycled)⌋` and
  `recycledAttested = ⌊recycled · actualReceived / (fresh + recycled)⌋`
  (§5c: the component caps are denominated in the destination-observed
  basis; a short delivery shrinks both and never underflows one; 3b's leg
  reconciliation needs both, and the attestation is one-shot, so both are
  written here; review r1) — ONCE, and the FIRST record is the one that
  stands: refused for an unknown packet and for a packet whose wire
  already carried the split, and for a second attestation whose scaled
  caps DIVERGE from the stored ones (the first is the source's record; a
  differing one is a faulty source, not a correction). A second
  attestation that scales to the SAME caps is accepted as a no-op and
  changes nothing — the send entry is deliberately re-sendable and the
  transport fee is paid up front and never refunded, so refusing a repeat
  of the same record would make the retry lever a fee-burning trap
  (review r2; the comparison is on the SCALED caps, so the same split
  expressed differently is recognised as the same record).
- **The attested caps are IMMUTABLE and the bound is DERIVED from them at
  use time** (review r1, r3). An earlier revision had 3b's parking step
  WRITE `freshAuthenticated` from the caps; that is wrong, and the reason
  generalizes: attesting is permissionless and parking is permissionless,
  so they occur in either order, and a bound snapshotted at parking from
  caps that were still zero reads as "no evidence" FOR EVER — the
  attestation is one-shot and no second parking transition exists, so
  exactly the packets an attestation was sent to evidence would be the
  ones it could never help. Nothing writes `freshAuthenticated` for an
  attested packet. The evidence rule calls one derivation
  (`LibRewardCustody.authenticatedFresh`) which reads the immutable caps
  behind ONE gate — the batch's acknowledged parked remainder (§5c: a
  batch with outstanding listed obligations is not classifiable at all)
  — so a late attestation is effective the moment it lands, whatever the
  order. In 3a that gate (`packetBatchReleased`) is a predicate that
  cannot be true: no batch lifecycle exists, so every packet reads the
  wire-typed figure alone and an attested packet still classifies
  recycled only, exactly as today. 3b replaces the predicate's body and
  nothing else about the evidence rule moves with it — the same shape
  the cutover's era check already uses.
- **The ingress records the day list's commitment for every old-wire
  arrival** (review r1): the flat hash of the payload's `dayIds` and their
  count, appended to the packet record — the same commitment 3b's compact
  admission materializes against — so a packet landing between 3a and 3b
  carries authenticated membership 3b can index, and nothing about a
  packet's membership is ever taken from an event.
- Tests: a short-delivered reservation's two caps are scaled and both
  persisted; a d5 packet's attestation is refused; a pre-d2 packet has no
  receipt and cannot be attested; an identical replay is a no-op and a
  divergent one is refused; the mirror-side
  receipt binds the attestation to exactly one packet; an attested packet
  still classifies recycled only (the bound unchanged — the lift is 3b's
  test); an old-wire arrival's day-list commitment matches its payload.

> **LANDED — PR #TBD.** As planned, with three things the plan did not
> state. **(1)** The MIRROR-SIDE INGRESS half of `RewardRemittanceFacet` —
> the budget delivery, the compensation delivery, the compensation-day hook
> and their helpers — moved verbatim to a new `RewardIngressFacet`: that
> facet had 285 bytes of EIP-170 headroom, and the ingress is exactly where
> 3b's admission and PR C's intended-era validation grow. Same selectors,
> same storage, refreshed together (the full refresh carries both). The four
> byte-identical copies of the receipt-key derivation collapsed into
> `LibRewardCustody.remitReceiptKey`. The alternatives — relocating the
> three quote views to the lens facet (their planning helpers are private
> and would have had to move into a library, and the keeper imports the
> quote ABI by facet), or a second receiver→Diamond call to stamp the
> commitment (one record written in two places) — were rejected.
> **(2)** A compensation delivery's one day is committed exactly as a budget
> delivery's list is, so every pre-d6 arrival's packet carries
> `dayListHash`/`dayCount`. **(3)** The evidence derivation is
> `LibRewardCustody.authenticatedFresh` behind the `packetBatchReleased`
> predicate (3a: `false` for every packet), and the cutover's three evidence
> reads — the classification bound, the correction bound, the packet view —
> all call it, so there is ONE place where evidence is decided. The
> attestation is kind 12 on the reward wire (`(kind, remitter, remitId,
> fresh, recycled)`, Base → mirror only), sent by
> `RewardRemittanceFacet.attestRemitSplit` (canonical, permissionless,
> re-sendable, quoted by `RewardRemittanceLensFacet.quoteSplitAttestationFee`),
> received by `RewardIngressFacet.onRemitSplitAttested` (messenger-gated,
> mirror-only), persisted by `LibRewardCustody.attestPacketSplit` as
> `freshAttested`/`recycledAttested`/`attested`. A test pins that an
> attestation writes nothing into `freshAuthenticated` and that a fresh
> classification still refuses after one.

**Transport epochs PR 3b — the epoch ledger and the uncontested draws.**
The bulk of §5c's mechanism, deployable dark on every deployment (no
old-wire packet exists on a refreshed chain until the legacy lane delivers
one) and exercised, until PR C unfreezes role changes, by old-wire packets
on the live era alone.

> **SPLIT INTO 3b-i AND 3b-ii, on measured size evidence this plan did not
> have.** Scouting 3b before writing it measured the EIP-170 headroom of
> every facet the allocation pass must reach: `InteractionRewardsLensFacet`
> 1,318 bytes, `InteractionRewardsFacet` 1,734, `RewardClaimFacet` 1,870,
> `RewardReconciliationFacet` 1,969, `RewardHorizonSweepFacet` 2,804. An
> `internal` library function is inlined into every contract that reaches
> it, so writing the pass as a library grows all of them at once, and the
> pass is larger than the reconciliation walks that forced #2206's facet
> split. The pass is therefore HOSTED on its own facet (`RewardEpochFacet`)
> with each consumer carrying only the call. Deciding that seam per consumer
> instead would meet the limit five separate times and turn the remedy into
> a patch per path — the failure mode the owner's re-scout rule exists to
> stop, and the one #1780, #1835 and #2206 each paid for.
>
> The split falls at the EVIDENCE/SPEND seam, so each half is whole:
>
> - **3b-i — the epoch ledger** (LANDED): the untyped per-packet balance,
>   the per-day MEMBERSHIP SET and cursor — each entry carrying its packet's
>   own immutable `arrivedAt` as DATA, never as its position; see correction
>   (a) below, which this summary restated the rejected wording of until
>   Codex #2232 r14. A 3b-ii implementer must not read cursor position as
>   oldest-first: `materializeTransportBatchPage` appends in caller-controlled
>   materialization order. Then the dispatch fan-out cap,
>   the compact admission and its paged materialization, the batch-keyed
>   parked remainder and its acknowledgment (the LIBRARY of both; the facet entries refuse every caller until 3b-ii — owner decision #2258), the batch gate on
>   classification, and the REAL bodies for 3a's two seams —
>   `packetBatchReleased` reading the batch's released flag and
>   `transportConsumedFresh` reading its fresh leg counter, which answers a
>   real zero until 3b-ii writes one. `RewardEpochFacet` is created here, so
>   3b-ii adds the pass to an existing facet rather than paying the
>   registration cost alongside the harder change.
>   ONE thing 3b-i had to add that this plan does not name: the wire's own
>   fact must TRAVEL to the ingress (`splitTyped`, supplied by the receiver
>   and appended to `onRewardBudgetReceived`). At ingress depth a d5 delivery
>   whose components BOTH FLOORED TO ZERO and a legacy one that transmitted
>   nothing arrive as the same two zeros — not a wholly recycled d5 delivery,
>   which is unambiguous at `recycledShare == amount` (corrected Codex #2232
>   r12) — so inferring the accounting path is
>   exactly the one-delivery-spendable-twice error §5c forbids. The receiver
>   and the Diamond must be refreshed together for it; the full refresh
>   carries both, and a mirror on an older receiver fails closed (the
>   transport records the failure; an operator re-executes the message by hand
>   after the upgrade — CCIP does not redeliver it, per `CcipMessenger`'s own
>   header and the cutover runbook. Corrected Codex #2232 r14).
>
>   TWO corrections this plan's own wording invited, both found in review
>   (Codex #2232 r3) and both recorded here rather than edited into the
>   paragraphs above, which stand as written.
>
>   **(a) "the per-day ARRIVAL-ORDERED index" describes a representation the
>   implementation cannot deliver, and does not need.** Materialization is
>   permissionless and asynchronous by design — the commitment is the
>   authority, not the caller — so which batch reaches a day's array first is
>   decided by caller timing. Making POSITION carry arrival would require
>   serializing every batch's indexing behind one global frontier, whose jam
>   (one batch whose committed list nobody re-supplies stalls the index for
>   every other batch) is a worse failure than the thing it fixes. What
>   arrival order is actually FOR here is this section's own preparer default
>   — fewest-remaining-member-days-first, *oldest on ties* — and the chain
>   never allocates by position in any case: §5c has the preparer compute the
>   assignment off-chain and the chain verify VALIDITY, precisely because "no
>   local greedy survives overlapping memberships". So 3b-i keeps the array as
>   a MEMBERSHIP SET and makes the order DATA: each entry is returned with its
>   packet's own `arrivedAt`, written once by the ingress that received it and
>   immutable. That key is also the only one correct for (b), which an append
>   order could never be.
>
>   **(b) the 3a-to-3b ROLLOUT POPULATION needed an admission, and this plan
>   implies one without naming it.** §5c records a day-list commitment on
>   every pre-d6 arrival "so a packet landing between 3a and 3b carries
>   authenticated membership 3b can index" — but 3b-i's only admission is the
>   ingress's, so those packets held untyped value with no epoch bounding it,
>   had their committed list refused as an unknown batch, and skipped the
>   classification gate entirely on a zero `batchId`. `admitLegacyTransportBatch`
>   is that entry: permissionless, with every figure read from the packet's
>   own record. One ambiguity is intrinsic and is resolved conservatively —
>   at ingress the wire's fact is TOLD to the Diamond, while a recorded
>   packet carries no such statement, so a d5 delivery short enough to floor
>   BOTH components away is admitted where the live ingress would not. That
>   direction binds the value to the days its own delivery named, a stricter
>   gate on the same funds and never a second claim on them; the opposite
>   default would leave genuine old-wire value permanently ungated.
>
>   **Corrected at review r5: that entry is the LIVENESS half, and alone it
>   does not close the gate.** The paragraph above treats
>   `admitLegacyTransportBatch` as the whole remedy for the rollout
>   population. It is not, because the entry is permissionless and therefore
>   OPTIONAL: nothing obliges anyone to call it, so a rollout packet rests at
>   `batchId == 0` indefinitely and the gate — which tested that field — kept
>   exempting exactly the population the entry exists to rescue, for however
>   long nobody acted. The ambiguity that made this hard to see is that a zero
>   `batchId` answers two different questions with one value: "is this packet
>   owed an epoch" and "has one been opened".
>
>   So the gate asks the PACKET, not the ledger. Whether an epoch is owed is
>   decided by the packet's own recorded shape — a 3a day-list commitment, an
>   untyped wire record, something still protected-and-unclassified — which the
>   ingress writes and which depends on nobody acting. One predicate
>   (`rolloutAdmissionStatus`), read by this admission and by the
>   classification gate alike, so the two can never disagree about which
>   packets are in scope. `batchId` reverts to what it always should have been:
>   the STATE of an epoch, never the test for whether one is owed.
>
>   The residue is stated rather than implied: a packet owed an epoch whose
>   committed day list cannot be EXHIBITED is no longer classifiable. Nothing
>   is lost — the value stays protected in `Unclassified`, where it already is
>   — but it stays there until the list is produced. That is §5c's own position
>   (the commitment is the authority) applied consistently, and it is the
>   conservative direction; the alternative is classifying value while the days
>   the delivery named can still draw on it.
> - **3b-ii — the uncontested draws**: the deterministic per-day allocation
>   pass, the `transportPaid / eraPaid / livePaid` split at rows 1, 5, 13 and
>   settlement, staging with references and deadlines and priority mode, the
>   dispositions and batch-bound replacement funding, the leg counters as
>   written quantities, the `eraBalance(era)` term, and the refusal of a
>   CONTESTED allocation until 3c.
>
> Row 13 does NOT run the pass, and the row-13 entry in §5d's matrix already
> says so: the predicate is a view and cannot run the bounded scan, so
> discovery is a separate permissionless stateful PREPARATION operation and
> the predicate reads an O(1) staged result. Read "run identically by rows
> 1/5/13 and settlement" below as the same allocation RULE applied to each
> caller's figures, not the same scan executed four times.

- One UNTYPED balance per old-wire packet, bounded by `actualReceived`,
  the listed `dayIds` as its membership filter; the per-day arrival-ordered
  batch index and consumption cursor (same caveat as §5c — "arrival-ordered"
  is this plan's wording, superseded by correction (a) in the 3b-i landed
  note: a membership set, with arrival returned as data); the `dayIds` fan-out cap enforced at
  dispatch — **and the compact admission for an old-wire packet whose list
  exceeds it** (review r1: a packet dispatched before the cap existed
  stays transport-executable, so 3b can neither index it by writing every
  listed day nor refuse an authentic delivery): admission stores the
  aggregate, the token delta and the day list's flat-hash commitment (3a's
  field); each materialization call re-supplies the payload, verifies the
  hash and writes one bounded page; retirement is the resumable RETIRING
  path. This is §5c's compact admission for the UNTYPED pre-d6 wires — the
  legacy and d2 shapes — whose value is in no shared ledger and therefore
  needs a batch balance to be spendable at all. It ships with the indexing
  it protects; the d6 wire's Merkle root and extent are 3d's.
- **A d5 packet has ONE accounting path, and it is not a batch** (review
  r2, r3). Its components are typed on the wire and credited to the shared
  live/bucket ledgers at ingress, today, before any of this. Admitting it
  as a batch as well would make the same delivery spendable twice — once
  through the batch, once through the ledgers it was already credited to —
  and admitting it as a batch with no balance would give it a membership
  that can reserve nothing and a retirement that retires nothing. So the
  days a d5 packet lists are funded from the shared ledgers like any other
  day, it takes no batch balance, no per-day index and no cursor, and the
  bounded-admission question does not arise for it: its ingress writes no
  per-day storage at all, exactly as it does today, and its day-list
  commitment (3a) costs one hash of calldata the sender already paid for.
  Review r2 asked for d5 in the compact admission on the premise that 3b
  would index its days; 3b does not, and this is the premise being
  corrected rather than the conclusion being dropped — the failure r2
  named (an over-cap packet that can neither be indexed nor refused) is
  unreachable for a wire that is never indexed.
- **The era term before PR C** (review r1, r2). There is one era and no
  retired era row, so the middle term of `transportEpoch → eraBalance →
  liveHeadroom` is ZERO: 3b puts the read behind one interface —
  `eraBalance(era)`, which returns nothing for every era until PR C's
  registry gives a retired era a row — and the live delivered-fresh ledger
  stays the third term, read once. The order and the settlement split are
  in their final shape from the start (`transportPaid / eraPaid /
  livePaid`, `eraPaid` identically zero because the term it records is),
  and PR C makes the middle term non-zero for retired eras without
  changing the order or the split. An alias of the live read in the
  middle position would count the same headroom twice — 10 live and a
  15 need reading as 20 available (review r2) — so the pre-C term is
  zero, not the live figure. No balance ships without its debit path:
  the debit path is 3b's, and its middle term is a real read that
  happens to read zero until there is a retired era.
- **Classification of an old-wire packet is gated on its batch** (§5c:
  the only route is the acknowledged parked-remainder path). The cutover's
  classification entry refuses a packet whose batch still lists an
  outstanding obligation and admits it once the remainder is parked with
  its acknowledgment — at which point `packetBatchReleased` starts
  answering yes for it and `authenticatedFresh` derives the bound from the
  immutable caps NET of the packet's fresh transport leg. **Nothing writes
  `freshAuthenticated` for an attested packet**, here or anywhere: an
  earlier revision had parking write it, which is the ordering defect 3a's
  note above records (review r3 — and the contradiction survived in THIS
  paragraph after the other was fixed, Codex #2224 r1). A d5 packet's
  components are typed and credited at ingress, so it holds no untyped
  batch balance and the gate does not concern it. Nor is it admitted:
  it takes no batch, no per-day index and no cursor (the rule above), and
  the only thing 3a records for it is its day-list COMMITMENT — a hash
  beside the packet, read by nothing, kept because a record of what a
  delivery claimed costs one hash and answers later questions the chain
  could not otherwise answer (Codex #2224 r2: an earlier revision said its
  day list "passes the compact admission", which contradicted the
  one-accounting-path rule outright).
- The deterministic per-day allocation pass — matching transport drawn
  first per component, scarce transport split by system-wide typed
  shortfall (fresh first on ties), the unarrived-day necessity constraint
  as on-chain validity checked again at settlement — run identically by
  the forfeit sweep (row 1), the expiry sweep (row 5), the executability
  predicate (row 13) and settlement, with the split `transportPaid /
  eraPaid / livePaid` recorded so each downstream chokepoint sees only its
  residual; the recycled leg's commitment released without a bucket debit;
  a transport-funded absorption as an in-holder transport→recycled
  attribution transfer.
- The packet's transport leg counters (`transportConsumedFresh`,
  `transportConsumedRecycled`) inside the combined per-packet bound, and
  the reconcile-first rule when a later attestation fixes the caps.
- Staging: per-obligation staged draws with batch references, the
  exhaustion transitions deferred to settlement, permissionless expiry,
  the batch-keyed cooldown, priority-mode reservations (non-renewable per
  obligation and batch, FIFO by preparation age), and retirement deferred
  while references stand.
- The batch-keyed pending remainder `(batchId, dayIds, amount)`, its
  membership-bound restore into the epoch, the operator dispositions
  (repatriation or evidence-backed classification, keyed by the batch,
  with the refusal they leave standing), and batch-bound replacement
  funding that clears a disposition by amount — offered only where a
  disposition leaves a RECORDED surviving liability, which under B's
  default closure rule none does (see the replacement paragraph in the
  3b-ii-A blueprint).
- **What 3b defers, and this is the question for the owner:** a CONTESTED
  allocation is REFUSED with a named reason until 3c lands, rather than
  settled immediately — where a draw is contested exactly when the batch
  it draws from is listed by the day of at least one OTHER known unmet
  obligation, distinct from the one being allocated and itself eligible
  for that batch (review r1: the allocating obligation's own membership
  never contests its own draw, and a batch with unarrived listed days is
  already excluded by the necessity rule). The predicate is evaluated
  when a draw is staged AND AGAIN at final settlement, exactly as the
  necessity constraint is (review r2): a staged allocation that has
  become contested by the time its last call settles — a competitor's
  obligation arrived meanwhile — is not settled; its staged draws unwind
  as a cancellation does (balance back to batches no cursor has passed,
  references released) and the obligation is refused with the same named
  reason until 3c's machinery can take it. Uncontested allocations — no
  such competitor at staging or at settlement — settle at once, as §5c
  says they must. The alternative is to ship 3b and 3c as one PR so no obligation is
  ever refused for a machinery gap; the cost is the review surface above.
  Either way no allocation settles that a later plan could have outdone —
  the deferral is the conservative side of the rule 3c completes.
- Tests: conservation per packet under every draw, restore and
  disposition; the allocation pass against §5c's own counter-examples
  (the fresh-first rejection, the day-order starvation, the
  membership-constrained case handed to a plan); a capped call that
  stages, retries and settles once; expiry and cancellation unwinding
  exactly; the leg bound with a reattribution on a later cap; the
  refusals; and the holder invariants under a handler that delivers
  old-wire packets.

> **3b-ii SCOUTED 2026-09-21, and cut in two on the same kind of evidence
> that split 3b.** Two measurements, taken after 3b-i merged (`ff92150df`):
>
> - **Round count.** 3b-i carried roughly a third of the bullets above and
>   took sixteen Codex rounds, past the fifteen-round cap, with the last
>   round arrested at the root. The remaining two thirds in one PR would
>   not fit under the cap; the cap is the owner's, so the cut is.
> - **Headroom, on `main` after 3b-i** (quick profile, same viaIR and
>   optimizer as production): `InteractionRewardsLensFacet` 1,318 bytes
>   free, `RewardReconciliationFacet` 1,413, `RewardCustodyFacet` 1,667,
>   `InteractionRewardsFacet` 1,734, `RewardClaimFacet` 1,870,
>   `RewardHorizonSweepFacet` 2,804; `RewardEpochFacet` 21,695.
>   `LibInteractionRewards` is inlined into four of the six tightest, so
>   every line the draw adds to the day walk lands in all four at once.
>   The 3b-i note's rule stands: the pass is hosted on `RewardEpochFacet`
>   and each consumer carries only the call.
>
> The seam is SPEND versus CLOSE-OUT, so each half is again whole:
>
> - **3b-ii-A — the draws (SPEND).** Everything an obligation needs to be
>   PAID from an epoch: the `eraBalance(era)` interface reading zero; the
>   per-day two-leg allocation rule (matching transport first per
>   component, scarce transport split by typed shortfall, fresh first on
>   ties, the unarrived-day necessity constraint) hosted on
>   `RewardEpochFacet`; the split `transportPaid / eraPaid / livePaid`
>   recorded at the claim's day walk, the forfeit sweep (row 1), the expiry
>   sweep (row 5) and settlement, each downstream chokepoint seeing only
>   its residual; the recycled leg's commitment released without a bucket
>   debit; a transport-funded absorption as the in-holder
>   `Unclassified → Recycled` attribution move (an epoch's value rests in
>   the holder's `Unclassified` row — the draw is a debit of that row, so
>   the conservation invariant the 3b-i suite already pins keeps holding);
>   the leg counters as written quantities inside the per-packet bound;
>   staging with batch references, deferred exhaustion transitions,
>   permissionless expiry, the batch-keyed cooldown and priority-mode
>   reservations; row 13's PREPARATION operation and its O(1) read; and
>   the refusal of a CONTESTED allocation with a named reason until 3c.
>   Nothing in this half opens the release entries.
> - **3b-ii-B — the close-out (RELEASE).** The per-day obligation check
>   #2258 asks for (below), the release entries opened on it — parking
>   permissionless and refused while any listed day is open or any
>   staging reference stands, the acknowledgment an operator act — the
>   batch-keyed pending remainder and its membership-bound restore, the
>   operator dispositions (repatriation, evidence-backed classification)
>   with the refusal they leave standing, and batch-bound replacement
>   funding that clears a disposition by amount, offered only where a
>   disposition leaves a recorded surviving liability. Lands after A: a release
>   before the draws exist would close out epochs nothing has drawn from.
>
> **The per-day obligation figure — what the scout found, and the shape
> it recommends.** #2258 recorded that no per-day outstanding-obligation
> figure exists and that answering the design's question meant walking
> entries. Four facts from the code bound the design space:
>
> 1. An obligation is a `RewardEntry`, a DAY RANGE `[startDay, endDay)`
>    per user and side; there is no per-day index of entries. A per-day
>    counter maintained on the settlement paths costs O(window) wherever a
>    settlement prices a whole window at once — and **that is only the
>    PRE-ARMING legacy slice** (corrected, Codex #2274 r2 P2). The first
>    draft of this fact said the forfeit and expiry sweeps price the
>    remaining window in O(1) off the cumulative curves and never loop
>    days, so a 365-day loan swept would write 365 cold slots (about 8M
>    gas), or the sweeps would have to become resumable. The blueprint
>    below establishes the opposite for ARMED days: both sweeps already
>    settle ONE DAY PER CALL through `processUserSideDay`
>    (`_forfeitEntryChunk` and `sweepExpiredEntry` each build a
>    single-entry set at the entry's cursor day), so a terminated-per-day
>    accumulator could ride the existing armed-day chunk — no new
>    resumable state, no O(window) transaction. Only the pre-arming
>    slice, which predates these transport batches and takes no transport
>    term in A, is priced whole-window.
>
>    **This reprices mechanism (i), and the repricing is an OWNER
>    question this note does not take.** The scout's rejection of per-day
>    counters rested on the O(window) premise this correction removes.
>    What survives it is narrower and still real: a hot-path write on
>    every armed day of every loan on every chain, for a check only a
>    mirror with a legacy delivery ever runs. Whether that is still
>    dearer than the closure proof is the owner's call — the
>    recommendation below is left standing rather than reversed inside a
>    scout note, with its cheapest rejected alternative now honestly
>    priced.
> 2. **A past day's covering set is FIXED.** Registration stamps
>    `startDay = today + 1` on every entry (new and re-registered), and
>    `_closeEntry` only ever SHRINKS `endDay` to `today + 1` — so no entry
>    can ever begin covering a day that has passed, and none can stop
>    covering one. "Every obligation on day `d` has terminated" is a
>    monotone fact about `d` once `d` has passed: provable once, true
>    forever, and a property of the DAY rather than of any batch listing it.
> 3. **The chain already enumerates a day's covering entries, verified.**
>    The mirror's commitment accumulation (`accumulateBatch`) takes
>    ascending entry ids from a keeper, refuses any that does not cover the
>    day, and proves COMPLETENESS by conservation: the walk is whole when
>    the per-day sum of visited entries' `perDayNumeraire18` equals the
>    day's recorded side total. That total is exact for the covering set
>    because of fact 2 (the frontier drop in `_applyDelta` is reachable
>    only by a retroactive close, which `_closeEntry` cannot produce).
> 4. Per-entry termination is already observable in O(1): `processed` for
>    a settled or swept entry, and for a part-claimed entry the claim
>    cursor `rewardEntryClaimNextDay` having passed the day.
>
> Five mechanisms were priced against these. (i) Per-day counters on the
> settlement paths — fact 1's O(window). (ii) A Fenwick tree over days —
> O(log D) per point update, but that is 14–32 cold writes per update at
> loan acceptance and at every termination; a claim already costs several
> hundred thousand gas per walked day and this would add most of that
> again per entry. (iii) Blocked prefix sums — four writes per termination
> and about 110 reads per queried day; cheaper, still a hot-path cost paid
> by every loan on every chain for a check only a mirror with a legacy
> delivery ever runs. (iv) Staging references alone, which is the letter of
> §5c's "a batch with outstanding staging references cannot be retired" —
> O(1), but blind to an obligation that has not yet drawn, which is
> exactly the #2258 scenario the owner chose to refuse. (v) **A per-day
> CLOSURE PROOF, which this note recommends and 3b-ii-B is written
> against unless the owner overrules it:** a permissionless, resumable
> walk with the SAME shape as the accumulation — ascending ids, a per-side
> cursor, the cover check, the conservation completeness test — where
> every visited entry must be terminated (fact 4) or the call reverts
> naming the entry, and completion stamps `dayObligationsClosed[d]`. Zero
> cost on any settlement path; paid once per day, ever, by whoever wants
> the batch closed; reused by every batch that lists the day. Two
> conditions the accumulation already carries apply here with more force,
> because this stamp is irreversible (Codex #2274 r1, two P1s):
>
> - **Admissible only after the mirror's OWN day close.** The side totals
>   the completeness test compares against are final only once
>   `RewardReporterFacet.closeDay` has folded the day
>   (`hasLocalInterestClose`); a Base grace/force-finalize stamps this
>   mirror's funding before that, and until the fold a busy day reads
>   as two zero totals — an EMPTY walk would pass conservation and stamp
>   a day closed with every covering entry unsettled. The send path
>   already refuses the report on exactly this race; the proof refuses
>   the same way, and a day never locally closed can never be stamped.
>
>   **The close stamp alone is NOT that guarantee — the fold frontier
>   must have REACHED the day** (Codex #2274 r2, P1; verified in code).
>   `hasLocalInterestClose` is `s.chainReportSentAt[d] != 0`
>   (`LibCommitmentReport.sol:194-199`), and `closeDay` stamps it
>   unconditionally after calling `advanceLenderThrough(d)` /
>   `advanceBorrowerThrough(d)` ONCE. Each helper advances at most
>   `MAX_FRONTIER_ADVANCE_DAYS` (730) and CLAMPS rather than reverting —
>   `if (through > cap) through = cap`, then stores the CLAMPED value as
>   the frontier — and `closeDay` never checks that either frontier
>   arrived at `d`. So after a deployment or reporter gap wider than 730
>   days, a permissionless caller can locally "close" a farther past day
>   whose side totals are still zero, and the r1 guard above then admits
>   the same empty walk it was added to refuse. The proof therefore
>   requires `lenderFrontierDay >= d` AND `borrowerFrontierDay >= d` in
>   addition to the close stamp. **And B adds a permissionless, resumable
>   frontier-advance entry** (Codex #2274 r4 P1): today `advanceLenderThrough`
>   / `advanceBorrowerThrough` run only inside `closeDay`, which stamps the
>   day after one clamped advance and cannot be retried, so a gap wider
>   than one advance would leave the frontier short of a stamped day with
>   no call able to move it — the guard would then block closure for every
>   batch listing that day. **The entry is bounded to strictly-past days**
>   (Codex #2274 r5 P1): the advance helpers cap each call only at
>   `frontier + 730`, so an unbounded permissionless entry would let anyone
>   run both frontiers years into the future, after which every loan
>   registered at `today + 1` finds its start and end writes silently
>   dropped by `_applyDelta` and is omitted from the folded totals — false
>   totals, false reports, false closure proofs. The entry carries the same
>   past-day bound `closeDay` does. **And the report already published is
>   a separate defect, not B's** (Codex #2274 r5 P1): `closeDay` stamps and
>   dispatches after its single clamped advance, so a day closed more than
>   730 days ahead ships a zero or partial report to Base that the
>   catch-up can move the frontiers for but can never resend. That is a
>   pre-existing reporter bug — filed as #2277: `closeDay` must not stamp
>   or dispatch until both frontiers reach the day, with a recovery for
>   days already stamped short — and B's frontier guard is sound only on
>   top of it, which is why it is a prerequisite rather than a B
>   deliverable. With the entry, catching a frontier up is permissionless
>   and already chunked, so the condition is always reachable by whoever
>   wants the day closed — it delays a proof, it cannot block one.
> - **A walk is the STARTER's, keyed `(day, starter, nonce)`, not a shared
>   per-day cursor.** With one shared cursor, a caller who submits a high
>   id while omitting a lower covering one advances the cursor past the
>   omission and the walk can never complete — every batch listing the
>   day is blocked, and the accumulation's remedy for that
>   (`resetCommitmentAccumulation`) is ADMIN-only. Per-starter walks
>   make the omission cost only its author: the poisoned walk is
>   abandoned, a fresh nonce starts another, and the day is stamped by
>   the first walk that completes. No reset entry, no admin in the loop,
>   and no way for one caller to spoil another's proof. Parking then
> re-supplies the batch's day list against its 3a commitment and requires
> every listed day stamped closed — paged with a cursor for a pre-cap
> batch whose list exceeds one page, which is the resumable RETIRING path
> the plan already names.
>
> **Residue, stated rather than implied — every condition that leaves an
> entry unterminated, and so a day unclosed** (the first draft named only
> the missing stamp; Codex #2274 r1 P2 named the rest). A day closes only
> when every entry covering it has terminated, and an entry terminates
> only by claim, forfeit or expiry. Each of these leaves it standing
> indefinitely:
>
> - a funding stamp that never arrives — the entry is unpriceable, so
>   neither claimable nor sweepable; exit: the lane's own remedies
>   (force-finalize, the manual budget path);
> - the protocol paused — the expiry clock is blocked and no claim runs;
>   exit: unpause, the clock resumes;
> - aggregate backing short of the entry's transfer test — the expiry
>   clock is blocked until funding lands; exit: funding;
> - `rewardClaimHorizonDays` disabled — no entry ever expires; exit: a
>   configuration act, with the horizon activation epoch guarding the
>   restart;
> - **a remainder that prices to zero** (Codex #2274 r5 P1) — a closed,
>   non-forfeited entry whose remaining window rounds to nothing (a last
>   day that rounds away, a cap already exhausted) prices to nothing
>   payable — and the two ways it does so leave DIFFERENT marks in the
>   pricing core (Codex #2274 r7 P1): an empty raw window is marked
>   UNPRICED (the core's empty-window state), while a remainder the
>   loan-side cap trims to zero is PRICED, with a zero capped user split
>   and its raw split standing. In both the expiry sweep returns without
>   processing it (nothing is pool-capped payable) and the executability
>   gate never starts its clock; unless its owner
>   submits a zero-value claim it is never `processed`, and a proof
>   testing `processed` would refuse the day forever over an obligation
>   that owes nothing. Exit: **B adds a permissionless retirement for
>   exactly this state**, and it is NOT a bare flag (Codex #2274 r6 P1):
>   the two ways a remainder prices to zero differ in what they leave
>   outstanding, and B tests them by TWO predicates, never by a single
>   "unpriced" reading — the core's empty-window mark for the first, the
>   priced-with-zero-payable state for the second (Codex #2274 r7 P1: a
>   retirement keyed on "unpriced" alone would retire raw dust and leave
>   every cap-exhausted entry, its days and its batches unclosable). A
>   genuinely empty raw window owes nothing and is marked
>   processed, moving nothing. A remainder trimmed to zero by a CAP still
>   carries its raw armed entitlement and the commitment behind it, so
>   the retirement runs the day primitive's ordinary terminal accounting
>   for it — the truncate-and-consume a capped day already takes, which
>   retires the commitment through `consumeArmedFresh` / the recycled
>   release and persists the day — rather than marking the entry done
>   over a commitment left outstanding forever. Either way the proof's
>   termination test stays "processed, or the claim cursor past the day"
>   and needs no second notion of done;
> - **the loan still open** (Codex #2274 r7 P2) — an entry whose loan is
>   `Active` or `FallbackPending` and whose window was not explicitly
>   closed is neither claimable nor sweepable: the claimability test
>   refuses it and the expiry sweep returns before processing it, so an
>   elapsed window stands until the loan itself ends. Exit: the loan's
>   own terminal — repayment, default, liquidation, the fallback's
>   resolution — or the lender sale that closes the entry; the entry then
>   routes by the terminal reason (a defaulted or liquidated loan forfeits
>   the borrower's side to treasury; a clean terminal and the lender's
>   side pay out). Until then every batch listing its days waits with it;
> - **the entry's owner sanctioned** — the claim refuses them and the
>   expiry clock does not advance while they are flagged, so the entry
>   can stand until the flag is confirmed; a confirmed flag's entry is
>   then forfeited by the permissionless owner sweep (resolution below).
>
> While any of these holds, every batch listing that day is unparkable,
> and therefore unclassifiable and unrepatriable: the value stays
> protected and visible in `Unclassified`. That is the conservative side
> the owner chose (#2258, Reading B). Six of these have exits the
> platform or its operator already holds, or that B adds. The sanctioned
> owner does not, and it is
> recorded here as an OWNER QUESTION for 3b-ii-B rather than decided: a
> single flagged claimant on one listed day holds a whole batch's
> release indefinitely. The two answers are to accept that (the
> earmark outlives the flag, value is never lost), or to give B one
> named, explicit exception — an operator disposition that may stamp a
> day closed over entries blocked ONLY by a sanctions flag, with the
> write-off recorded — which is the kind of machine-bypass B otherwise
> exists to remove. B proceeds on the first absent a different answer.
>
> **Resolved (owner 2026-10-02, #1566 sanctions reward forfeit):**
> neither answer is taken. Interaction reward not yet delivered to a
> wallet whose flag is CONFIRMED — authoritative oracle reads across a
> three-day window with no gap over one day, under the same oracle —
> is forfeited into the recycle bucket as forfeited reward by a
> permissionless owner sweep. Its stamp records the entry where the
> permissionless per-loan forfeit sweep reads it, so after a stamp the
> loan sweep, run by any caller, is the guaranteed settle path whatever
> the owner's later status or the oracle setting; the entry terminates
> and stops holding the day: there is no indefinite hold and no operator
> write-off. Until the flag is confirmed (and, for an entry whose loan
> is still open or awaiting its fallback resolution, until the loan
> resolves) the entry still holds the day, as above. Reward already in
> the vault stays frozen; loan value is untouched.
>
> **Revised (owner 2026-10-14) — earned-while-flagged is forfeited,
> earned-before is held apart.** The 2026-10-02 rule forfeited ALL
> undelivered reward once the flag confirmed, pre-flag earnings included.
> The owner narrowed it: after a wallet is flagged nothing is paid to it
> until the flag is revoked; reward earned WHILE it was flagged is
> forfeited; reward earned BEFORE is the wallet's and is paid once the
> flag is revoked. Three refinements were ratified with it:
>
> 1. *Confirmation still gates the forfeit.* Nothing is forfeited on one
>    read. A chain of authoritative Flagged observations (three-day span,
>    no gap over one day, one oracle) is still what makes a flag count; a
>    flag revoked before its chain confirms forfeits nothing, and what it
>    held meanwhile pays.
> 2. *"Earned while flagged" is by reward day, from evidence.* A confirmed
>    chain defines a WINDOW: from the day of its first Flagged observation
>    through the day of its last. A stored chain is confirmed exactly when
>    `lastSeenAt ≥ flaggedAt + CONFIRM_SECS` — only the confirming
>    observation can write such a word — so the window is a property of
>    the evidence alone. When a confirmed chain ends (a Clean read clears
>    it, or a new chain restarts over it) its window is RECORDED, append
>    only, so a day settled later — even after revocation, by the wallet's
>    own claim — still forfeits. Days after the last Flagged observation
>    and before the clean read are not in the window (benefit of the doubt
>    on unobserved time; the keeper observes a held wallet every six hours).
> 3. *Held value is set apart, not left in the reward machinery.* A
>    confirmed-flagged owner's pre-flag reward is SETTLED — priced and
>    retired exactly as a claim would — and delivered into a per-wallet
>    held balance in its own custody row (`SanctionsHeld`), every move a
>    row move plus an event. The obligation then terminates like any paid
>    claim, so an indefinite listing pins no day, no delivery release, no
>    staging encumbrance and no era: the very problems the 2026-10-02 rule
>    was chosen to end. No deadline is needed; the balance blocks nothing.
>
> **Mechanism.**
> - *One predicate, applied where a claimant's day settles.* "Day `d` was
>   earned while a confirmed flag stood" is ONE function (it reads the
>   recorded windows and the stored chain's own window). The recorded
>   windows are sorted by first day — chains end in order — and a window
>   that touches or overlaps the last recorded one is MERGED into it, so
>   the predicate binary-searches them and a day costs log(windows) reads
>   however long the listing history (#2489 r5; the linear scan grew as
>   windows × settled days). A chain that ended before the interaction
>   launch, or while no launch is set, names NO day: every pre-launch instant
>   maps to day 0, so such a chain read as the window `[0, 0]` and forfeited
>   the real day 0 of a wallet clean by then; only a chain straddling the
>   launch is clamped to begin at day 0. The predicate prices against
>   `RewardEntry.user`, so a loan-close REPOINT to the position's holder
>   would re-price every earned day against the holder; when either wallet
>   carries sanctions history the entry is never re-priced against the
>   holder (Codex #2489 r13/r15): at loan close it is kept whole with its
>   earner (`repointKeepsEarner`, announced); at a consolidation of an OPEN
>   entry (`LibConsolidation`, an active loan) it is SPLIT at today
>   (`_splitAtTransfer`: the earner's `[start, today+1)` closes as a
>   claimable entry — the `transferLenderEntry` shrink minus its forfeit —
>   and a fresh `[today+1, end)` entry opens for the holder with the loan
>   pointer on it; the per-day series is unchanged). A per-day earner
>   history was tried and withdrawn: it put bytes into the pricing loop every
>   staging host inlines, and `RewardStagingFacet` has 207 B of room. Both
>   repoints run on `InteractionRewardsFacet` behind self-calls
>   (`reanchorRewardEntriesInternal` from `closeLoan`,
>   `repointRewardEntryInternal` from the consolidation): `closeLoan` is
>   inlined into every loan-closing facet and the consolidation into eleven,
>   several at the limit. The legacy slice's window share
>   (`legacyWindowShareFull`) reads the same sorted array the same way
>   (#2489 r7): it binary-searches the first window that reaches the slice
>   and stops at the first that starts past it, then the live chain's own
>   window — so a slice's cost is bounded by the windows it meets, not the
>   wallet's whole listing history. It is applied at
>   exactly the two places a claimant's day is SETTLED: the claim walk's
>   day loop marks the day so the pricing routes every entry's share to the
>   treasury (forfeit) legs, and a staged day's payout page forfeits the
>   claimant's share itself — whatever the reservation priced, so a staging
>   record's revalidation keeps comparing the entries' lifecycle routing
>   only. The forfeit and expiry walks route to the treasury regardless. The
>   legacy (pre-`D*`) per-day window FORFEITS a window day (#2489 r4): the
>   day is priced exactly as a paid day, charged to the pool and credited to
>   the bucket as forfeited reward through the claim's treasury split —
>   earlier revisions cleared it unpaid, which read as never emitted; the
>   spec routes it to the bucket; the legacy entry
>   slice is split by day as it settles — the window's share, read off the
>   same telescoping curve the per-day legacy need uses, goes to the treasury
>   legs, the rest to the user — and its epoch-funded part is attributed
>   user-first up to the user's share. Only a two-read fast path ("this
>   wallet has no sanctions evidence and no recorded window") is inlined in
>   the walks, which sit at EIP-170; the window loop and the slice share run
>   on hosts reached by self-call. The claim body settles the legacy slices
>   itself and walks only the armed days on the hosted walk, which is what
>   gave the walk room for the day check.
> - *Settlement of a confirmed-flagged owner* is the claim itself, run on
>   the owner's behalf by a permissionless entry that first observes (so
>   it doubles as the chain's heartbeat) and proceeds only on a confirmed
>   verdict, with the internal `SanctionsHeld` destination: the user legs
>   are set apart, the window days forfeit through the primitive. The
>   public claim entries refuse that destination. A staged day's last page
>   applies the same split: a window day's user share forfeits at once; an
>   unconfirmed flag still waits (bounded by confirmation or revocation); a
>   confirmed flag's pre-flag day is set apart; a record whose destination
>   is `SanctionsHeld` is set apart.
> - *Release* is the wallet's next ordinary claim once it is no longer
>   barred: the held balance leaves its row and is delivered with the
>   claim, to the venue the claim names. It was charged to the pool and the
>   delivered ledger when it was set apart, so the release spends neither
>   again. A release-only claim pays the held balance by itself (#2489
>   r1), so a claim whose other legs cannot complete — an exhausted pool,
>   say — never strands it; it refuses a barred caller like every claim.
> - *The claim gate observes* (#2489 r1). Every public claim entry
>   refuses through the classifier's committing observation, not the view
>   check: a Clean reading at a claim commits the clear (marker and chain
>   end), so a later flag starts a new chain rather than extending one the
>   clean reading should have ended.
> - *Custody.* Activated: setting apart is three in-holder moves (live
>   fresh, recycled, epoch-paid) into `SanctionsHeld` — the live-fresh
>   move records the payout once, as a delivery would — and a release is
>   one debit of that row (which records nothing further) delivered through
>   the Diamond's vault-or-wallet route. Not activated: the tokens stay at
>   the Diamond, the held total is netted out of the fresh backing room the
>   payout gates read, and the activation ceremony requires the row to
>   equal the held total (relocated beforehand by the bootstrap writer, as
>   the recycled row is).
> - *Removed:* the entry-level forfeit stamp, its eligibility rule and lens,
>   and the owner forfeit sweep — the settle entry replaces them.

>
> Owner questions carried, unchanged: may 3b-ii-A defer CONTESTED
> allocations to 3c (the plan recommends yes, and A is written that way);
> and whether the closure proof above is the accepted mechanism, on which
> B proceeds as recommended absent a different answer.

> **3b-ii-A implementation blueprint (scouted 2026-09-21, before code).**
> Where the draw lands at each of the four sites, read off the settlement
> paths as they stand, and the two places the scout found the plan's
> wording needs a decision.
>
> *The claim (settlement, and the figures row 13 reads).* The claim already
> walks a user's side days one at a time — `_walkSideDays` calls
> `processUserSideDay(user, d, set, pool, dry)` for the lowest pending day,
> gets a `DayCharge` whose `toUser` / `toTreasury` / `cappedOff` are each a
> two-leg `EntrySplit`, persists the day and advances the entries'
> `rewardEntryClaimNextDay` — bounded per call by
> `MAX_INTERACTION_CLAIM_DAYS` and resumable. So the per-day two-leg need
> the allocation rule wants is ALREADY computed per day, and a day settles
> atomically inside the call that priced it. The transport term therefore
> enters PER DAY, inside the day primitive: once the pre-pass has summed
> the day's two gross needs, the primitive asks the epoch facet for the
> day's allocation (`getTransportAllocationForDay` — the plan through the
> one shared index walk, split by §5c's rule) and applies it by INFLATING
> the attribution loop's local bounds — the transport fresh is added to
> the delivered bound and the transport recycled to the bucket, the loop
> itself untouched — so the attribution keeps exactly the fresh a
> transport-first pass would. What the epochs paid is then read off the
> aggregates BY DESTINATION AND BY SOURCE: `DayCharge.transportUser` and
> `DayCharge.transportTreasury`, each a fresh leg and a recycled leg, the
> user's legs filled first as the loop's user pass is. Four figures, not
> the two an earlier draft of this paragraph named (Codex #2274 r8 P1): a
> single two-leg total could not say whether an epoch-paid fresh unit
> leaves `Unclassified` for the claimant's wallet or is reattributed to
> `Recycled` for an absorption, nor yield the two residual operands the
> facet charges; as built, every payout, absorption, delivered charge and
> bucket operation reads its own leg. All of it comes **AFTER the
> `PoolBudget.fresh` term, which binds the FULL fresh entitlement** (Codex
> #2274 r2, P1). `fresh` is not a funding
> ledger: it carries the 69M lifetime emission cap and the D1 ceiling
> (`LibInteractionRewards.sol:5690-5708`, which says so and explains why
> the delivered bound is kept out of it), and a transport-funded payout
> is still emission — which is why the chokepoint paragraph below has
> `interactionPoolPaidOut` taking the full fresh figure. Deducting
> transport from the component first would invert that: a 5-fresh day
> with 5 matching transport passes a zero-headroom bound on a zero
> residual, then raises `interactionPoolPaidOut` by 5 past the cap. So
> the lifetime cap and the D1 ceiling are applied to the whole fresh
> entitlement before transport is attributed, and only the delivered
> ledger and the bucket operate on residuals.
>
> The primitive stays a view (the preview shares it); the settle wrapper
> then DRAWS exactly the four legs' sum from the batches, in the plan the
> read returned — the read and the debit are one transaction, so a claim
> needs no staging. The preview's dry run carries a SHADOW balance per
> scanned batch through the whole domain pass (Codex #2274 r8 P1): each
> day's planned draw is folded into an overlay the next day's coverage
> read subtracts, so a batch listing two days is counted once across a
> preview, the expiry gate's reading and the settlement alike — as built,
> `ovIds` / `ovDrawn` on the dry-run state, pinned by the preview's
> two-day cell; the settle path passes an empty overlay, since the storage
> the draw just wrote is its truth.
> `_persistDay` persists the FULL slices — the entitlement paid, whatever
> funded it, so the D1 allowance, the loan-side lifetime allowance, the
> rewarded-day counts and the entry cursors all record it (Codex #2274 r4
> P1; the code does this: the transport-covered fresh is inside the kept
> amount the loop writes) — and only the pool-budget debits that follow
> see the residual legs.
>
> *The allocation DOMAIN is the settlement call, and the deficits are
> totalled over it* (Codex #2274 r2 P1 and r3 P1, together). §5c rules
> that scarce transport is split by typed-source contention — each day's
> matching transport relieves the leg carrying the greater deficit against
> the shared typed sources, fresh first on ties — and not by that day's
> local shortfalls alone: with day A needing 5F/5R and holding a matching
> 5-batch, day B needing 5R, shared live fresh 5 and bucket 5, a local
> rule parks A's transport on fresh, drains the bucket on A, and B reverts
> against nothing although transport→A-recycled, live→A-fresh, bucket→B
> settles everything. But a WHOLE-OBLIGATION prepass is not the rule
> either (r3): an obligation is a whole `RewardEntry` and a long one
> settles across many calls, so scanning its 31–365-day remainder before
> every draw defeats the gas bound the settlement model rests on. The
> domain is therefore the one the model already has: **the days one call
> prices for one claimant** — at most `MAX_INTERACTION_CLAIM_DAYS` for a
> claim, exactly one for a sweep's SETTLEMENT. That is the ALLOCATION
> domain — how one epoch's coverage is divided between a day's two legs
> as that call settles it — and nothing else (Codex #2274 r7 P1): row
> 13's executability reading, in the sweep's own pre-removal gate exactly
> as in the view, is always taken over the CLAIM's domain — the
> claimant's whole chunk, every entry and the legacy window — through the
> claim's dry run (the armed-need view → the hosted dry run → the claim's
> domain pass; A1's code does this and nothing else), so an entry with
> matching transport whose sibling is unfunded reads non-executable
> exactly as it does today, and the terminal sweep's one-day domain
> changes only how that day's coverage is split when it is settled.
> Typed demand is totalled over that
> domain ONCE per call, through the same dry-run pricing the previews
> already run (hosted on the epoch facet, and skipped entirely on a chain
> with no epochs); the walk carries the remaining domain needs down, and
> each day's allocation relieves the day's own shortfalls first — a day
> cannot settle otherwise — then hands the rest to the leg with the
> greater remaining domain deficit, fresh first on ties. Nothing is
> persisted and nothing crosses a chunk. What crosses a chunk — a long
> obligation's later days, and other claimants' demand on the same
> shared sources — is the overlapping-membership matching §5c assigns to
> an off-chain plan verified on chain, which is 3c; A states that residue
> in those words rather than implying a scan it cannot afford. The
> previews row 13 reads run the same domain pass, so the predicate and
> the settlement split a day identically.
>
> *Row 13.* In A1 the predicate's need comes through the same bounded
> per-day coverage read the settle makes — the dry run prices each day
> against its cursor-visible epochs, within the scan window, and reports
> the net armed need — so with transport as the only backing the
> executable-now reading is TRUE, the expiry clock accrues, and an
> abandoned entry expires and absorbs from the epoch (pinned by the A1
> suite's expiry test). What the preparation operation adds in A2 is the
> O(1) staged figure for a day WIDER than one window; §5c's "the
> predicate cannot run the bounded batch scan" is a statement about that
> case, not about a day one window covers (Codex #2274 r4 P1 read it as
> the general case). Concretely: `_entryExecutableNow` tests an aggregate need against
> `deliveredFreshBound` and the bucket. It gains the same per-day allowance
> through the dry-run walk the previews already use, so the predicate and
> the settlement price a day identically; the drought and delivered tests
> run on the residual legs, as the matrix requires.
>
> *Rows 1 and 5 (the sweeps).* CORRECTED on a second read of the sweeps
> (the first draft of this paragraph said they price whole windows and
> would need a new per-day walk): only the PRE-ARMING legacy slice is
> priced whole-window in O(1) off the cumulative curves. For ARMED days
> both sweeps already settle ONE DAY PER CALL through the same
> `processUserSideDay` the claim uses — `_forfeitEntryChunk` builds a
> single-entry set at the entry's cursor day and `sweepExpiredEntry` does
> the same — and persist it with `_persistDay`. So the four sites (the
> claim walk, the preview walk row 13 reads, the forfeit chunk, the
> expiry sweep) reach ONE function for an armed day, and the transport
> term enters there once: the day primitive reads the day's cursor-visible
> coverage itself, the three settle wrappers draw what the charge reports,
> and the dry-run wrapper draws nothing. No new walk. The legacy slice's
> days predate the arming and are funded by the schedule; they take no
> transport term in A, which is stated rather than implied — **and there
> is a population that leaves waiting** (Codex #2274 r4 P1): an active
> mirror can receive an untyped old-wire remittance listing a pre-`D*`
> day, since the canonical send passes pre-cutover days through, and 3b-i
> opens an epoch for it. Closure 2 bounds the legacy claim and sweep
> branches by delivered headroom, which that packet does not feed until
> it is classified, and classification is gated on the release, which
> the owner closed until B (#2258). So that obligation waits — but it
> waits on the RELEASE, not on A's draws: before 3b-i it would have been
> funded by classifying the packet, and that door is the one #2258 shut.
> A per-day transport draw for the whole-window legacy slice is a
> different piece of work (the slice is priced in O(1) off the cumulative
> curves and has no per-day loop to hook), and it is recorded as A2's
> beside the staging, with the population named; the value stays in its
> epoch meanwhile, exactly as a wide day's does. Cost: one
> storage read per settled day when no batch lists it, and **a global
> short-circuit — no batch ever admitted on this chain — makes it zero**,
> which is every chain without a legacy delivery.
>
> *The chokepoints, with what each sees.* Read from `RewardClaimFacet`'s
> settlement sequence and the two sweep facets:
> `interactionPoolPaidOut` and `consumeArmedFresh` take the FULL fresh
> figure — the first is the 69M emission cap and a transport-funded payout
> is still emission, the second retires the commitment the delivery made,
> which ends whether the epoch or the live ledger paid it;
> `chargeDeliveredFresh` (the delivered ledger) and `LibVpfiRecycle.consume`
> (the bucket debit) take RESIDUALS only; the recycled leg's commitment is
> released through `releaseCommitment` with no bucket debit (the design's
> transport-specific retirement); the payout primitives
> (`custodyPayoutToWallet`, `vaultCreditFromRewardCustodyERC20`) gain a
> third, transport leg released from the holder's `Unclassified` row, where
> an epoch's value rests; and an absorption's transport share
> (`absorbRewardFresh` at rows 1 and 5 and on the forfeit branch of a
> claim) becomes the in-holder `Unclassified → Recycled` move with the
> bucket credited and no delivered-ledger charge.
>
> *What a draw steps down, and what backs what* (Codex #2274 r3, two
> P1s; both verified against the code). A draw's packet half steps
> `IngressPacket.unclassified`, `rewardCustodyUnclassifiedUncounted` and
> `rewardBudgetFreshUncounted` down through the SAME function a
> classification's take uses — extracted so the two exits cannot drift —
> and touches none of the classified figures: a draw spends untyped value
> on an obligation, it does not type it. It records the same amount as the
> packet's own `drawn` exit (appended), so the packet's declared identity
> `unclassified + classifiedFresh + classifiedRecycled + disposed + drawn
> == protectedCumulative` holds after every draw (Codex #2274 r8 P1: the
> first cut stepped the remainder down alone and the packet identity, as
> distinct from the batch's, stopped balancing on the first draw; the
> invariant suite's packet cell and the draw suite now state it with the
> term). The `Unclassified` row identity
> (row == uncounted held + returned held) therefore holds after every
> draw, and the batch's conservation identity is `admitted == balance +
> parked + debited + consumedFresh + consumedRecycled`, which the
> invariant suite already carries. And live BACKING is separated from the
> emission cap at all three sites: the 69M/D1 term stays the pool budget
> applied to the FULL fresh leg (an epoch-paid payout is still emission),
> while live backing bounds only the live-paid residual — the sweep
> facets fold it into the delivered term rather than into the pool budget
> (a backing shortfall still defers, now as a delivered-caused one, and an
> epoch-paid forfeit or expiry settles while the live row is empty), the
> claim's backing check reads the fresh net of the epoch-paid legs, and
> row 13's need comes through the same netted dry run.
>
> *Replacement funding — what it is for, and how it is consumed* (Codex
> #2274 r7, r8 and r9, resolved together). Under B's closure rule no
> disposition precedes a day's terminal closure: parking and disposition
> follow the proof that every entry covering the day has terminated, and
> no entry can begin covering a past day afterwards (fact 2). A
> disposition therefore leaves no obligation behind it, and value funded
> "in replacement" after one would have no consumer — a draw could never
> reach it, and the earlier drafts of this paragraph, which had draws
> spending replacement packets after the original, described a path that
> cannot arise (Codex r9). Replacement funding exists for exactly ONE
> case: a disposition that leaves a SURVIVING LIABILITY on record — the
> named exception above, an operator stamping a day closed over an entry
> blocked only by a sanctions flag, with the write-off recorded. That is
> an owner question; B proceeds WITHOUT the exception, and without it
> offers no replacement funding at all. **Since resolved (owner
> 2026-10-02):** the exception is not taken — a confirmed flag forfeits
> the entry instead (the sanctioned-owner resolution above) — so
> replacement funding has lost its only named case and B carries none;
> the rest of this paragraph is kept as the record of the alternative.
> Where the exception is taken, the
> write-off record is the consumer: it names the claimant, the day and
> the two legs written off, and a replacement transfer "clears the
> disposition by amount" by stepping that record's outstanding figure
> down — never by re-entering the day draw. Each transfer is its own
> packet (kind `Replacement`, keyed by the batch and a per-batch sequence,
> its own `actualReceived`, never rewritten — Codex r8: one second packet
> could hold only the first transfer), and it leaves through ONE recorded
> exit, `liabilityFunded`, so its identity `unclassified +
> liabilityFunded == protectedCumulative` holds per packet; the batch
> keeps the cumulative `replacementFunded` beside `admitted`, the identity
> gaining it on the funded side and the funded liability on the exit
> side. No draw ever crosses a replacement packet: the hot path is the
> liability record — O(1) per transfer, O(1) per payout — and the
> provenance list is read only by paginated reconciliation views, so a
> disposition refilled through many small transfers costs each transfer
> its own record and nothing more (Codex r9). The draw's packet half
> above is therefore always the ORIGINAL packet's, one draw source per
> batch: the batch's leg counters and the packet's `drawn` agree by
> construction, and `authenticatedFresh` nets the packet's own fresh
> draws exactly (Codex r9: per-packet component counters would be needed
> only where a second packet can be drawn from, and none can). Nothing in
> A1 changes: A1 admits no replacement and records no write-off.
>
> *Hosted where.* The draw and the leg-counter writes live on
> `RewardEpochFacet` (21.7 KB free) behind a Diamond-internal entry;
> `LibInteractionRewards` carries the allocation call in the day primitive,
> the `_attributeLegs` ordering, the four-leg `transportUser` /
> `transportTreasury` figures on `DayCharge`, and one cross-facet draw call
> in each of the three settle wrappers. The
> `eraBalance(era)` read is one interface returning zero, in the middle
> position, so PR C changes a body and not an order.
>
> *Ratified departures — PR #2276 through its second Codex round.* Each
> item below is a decision THIS DESIGN takes, superseding the paragraph
> above that it names; the paragraphs are read subject to it, A2, B and
> 3c build on the ratified form, and the implementation conforms to it —
> the list is the record, not the code (Codex #2274 r9: a note that let
> the implementation override the design would have reversed the
> repository's precedence rule and turned any discrepancy into a
> specification change). (1) the
> coverage read, the allocation, the draw and every dry run walk a day's
> index through ONE plan (`planTransportDraw`) — fewest listed days first,
> oldest arrival on ties, index position last — and a batch whose
> membership is still being paged is invisible until whole; (2) the
> claim's dry run, the domain pass and the domain probe are hosted on a
> read-only `RewardEpochViewFacet` (the ledger facet went over EIP-170
> carrying them) and reached by staticcall, the wallet-or-vault delivery of an epoch-paid
> claim on the custody facet, and the sweeps' epoch-paid legs are absorbed
> through the hosted settle — the lens facet fell from 25 KB to 13 KB and
> the settle facets keep only a few hundred bytes of EIP-170 headroom, so
> A2 adds its reads beside the view facet's, never on a settle facet;
> (3) row 13 reads the walk's OWN draw on the bucket (a deferred day
> included) and a scan-window flag, delivered as one `ArmedNeed` struct
> the three gates decode once, and the lens keeps its flat shape with
> three outputs appended; the public armed need counts the epoch-paid
> fresh and reports the live-funded part beside it; (4) the domain pass
> decides from the ledger — the chunk's own days, enumerated without
> pricing — whether any listed epoch is in reach, so there is no admission
> counter and nothing to backfill on an in-place upgrade; (5) the draw
> records `drawn` on the packet, so the packet identity above holds;
> (6) the two sweeps carry the pool cap and the backing room to the engine
> separately, and the per-batch "which bound binds" flag is gone.
>
> **Two decisions the plan's wording leaves open, and how A takes them.**
>
> 1. **Staging is the EXCEPTION path, and A ships without it — as A1.** A
>    claim's day and a sweep's entry each settle inside the call that
>    drew, so the only case that leaves draws unsettled is a scan cap hit
>    mid-day: more batches list the day than one call may scan. A1 draws
>    NOTHING on such a day — the day defers exactly as a bucket shortfall
>    defers it today, and a sweep returns retryable — so there is nothing
>    to stage and nothing to unwind; §5c's "draws reverted leave the next
>    retry facing the same live batches with no progress" is the cost, and
>    it is bounded to days wider than the cap. A2 adds the staging record
>    with batch references, deferred exhaustion, permissionless expiry, the
>    batch-keyed cooldown, priority-mode reservations and row 13's
>    PREPARATION operation — the machinery that makes a wide day
>    progress. The reason for the cut is the same as 3b-i's: a single PR
>    carrying both would not fit under the round cap, and the cap-hit
>    refusal is the conservative side (value stays in the epoch; the
>    obligation waits).
>
>    **What "the obligation waits" costs, stated rather than implied**
>    (Codex #2274 r2, P1). Nothing bounds how many batches may list one
>    day — the legacy lane can legitimately produce arbitrarily many
>    small batches for a single day — so a day listed past the scan cap
>    does not merely defer: NO call can make progress on it. Every claim
>    and every permissionless sweep reaching that day waits until A2
>    lands, however well backed the obligation is, and the retry faces
>    the same live batches each time. The cap hit is conservative about
>    VALUE (nothing is drawn, nothing is stranded) and not about
>    LIVENESS, and the earlier "bounded to days wider than the cap"
>    described the trigger, not the duration. Codex reads this as making
>    the staging machinery a correctness prerequisite rather than a later
>    slice — i.e. that A1 and A2 should ship as one deployment.
>    **That is a question about the A1/A2 cut, which a scout note does
>    not get to settle; it is recorded here for the owner** alongside the
>    CONTESTED deferral below. Note the answer is additive either way: if
>    they ship together, A1 as written is unchanged, it simply gains A2.
> 2. **"Contested" is read as the plan's own definition of KNOWN.** The
>    plan refuses a draw when the batch is listed by the day of another
>    known unmet obligation. There is no per-day enumeration of unmet
>    obligations (the closure-proof note above is what it would cost to
>    build one), and §5c's machinery names an obligation as known to a
>    batch when it holds a STAGING REFERENCE on it. A therefore reads
>    contested as "another obligation's reference stands on this batch" —
>    an O(1) test at draw time and again at settlement — which in A1, with
>    no references yet, is never true, so every A1 draw is uncontested and
>    settles at once. The wider reading ("any other listed day not yet
>    proven closed") was rejected because it deadlocks every multi-day
>    batch until 3c — no day can draw while another listed day is open,
>    and the other days cannot close without drawing. This is the same
>    owner question the plan carries (defer contested to 3c), stated with
>    the reading A takes, so a different answer changes A2, not A1.
>
>    **And what "never true in A1" costs, stated** (Codex #2274 r2, P1).
>    With no staging references in A1 the contention guard is
>    unreachable, so every A1 draw settles at once — including a draw on
>    a batch that a second, less flexible obligation was the only
>    feasible claimant of. First caller wins, and the other obligation is
>    stranded until 3c's challenge machinery can reorder them: the
>    cross-obligation failure §5c's machinery exists to prevent. The
>    narrow reading is still the one A takes, because the wider one
>    deadlocks every multi-day batch until 3c (above) — but it is taken
>    KNOWING this, not on the premise that A1 has no contention to guard.
>    Both readings are now recorded with their cost, and which one A1
>    ships with is the owner's open question, not this note's.
>
>    **And across chunks** (Codex #2274 r7 P1, recorded with the two
>    above). A1 persists no allocation across settlement chunks and
>    settles every draw at once, so an early chunk's split can spend a
>    scarce shared epoch on a leg the live sources could have paid and
>    leave a later chunk — the same obligation's later days, or another
>    claimant's — short, with nothing staged for 3c to displace once the
>    value is paid. A1's two mitigations are real and partial: each day
>    relieves its own shortfalls first, and the draw order spends the
>    epoch listing the fewest days first, keeping a wide epoch for the
>    days only it can fund. What they do not cover is the cross-chunk
>    case, and the remedy named — persist the full-domain decision, or
>    defer a draw whose feasibility depends on later chunks — is the
>    staging record A2 adds. It is the same A1/A2 cut question, and it
>    stands with the other two for the owner.
>
**Transport epochs PR 3c — the contested-allocation machinery.** The
bonded exclusive challenger slot as one O(1) transport-domain flag; plans
as committed roots over paginated assignment pages, shadow-validated
against the pinned pre-incumbent snapshot, the page count capped by the
snapshot's recorded domain size, the deadline and the bond sized to it;
the superset-coverage displacement rule; the settlement-only grace after
every lapse or loss; the atomic active-root switch with lazy, resumable
unwind of the loser. Lifts 3b's deferral. Must land before PR C unfreezes
role changes — a late legacy packet after a transition is exactly the
contended case.

> **HELD — owner decision 2026-10-05 (#2387).** 3c-1 shipped the refusal
> half: a contested draw is withheld by name and unarrived-day batches serve
> as the necessity tier. The displacement half — 3c-2 (the dark plan format
> and its page verification) and 3c-3 (the bonded slot, suspension, switch,
> unwind, grace) — is HELD, because on this code base no incumbent can exist
> to displace: a record never stages from a contested batch, arrived days'
> facts are monotone, and the two things this paragraph's last sentence was
> written for are handled upstream — PR C-3's day-resolved placement puts a
> late era-less packet in the live or quarantined era by its listed days, and
> A2-ii's non-settlement window orders contested waiters (oldest registrant
> first, one priority at a time). The slot's scope (per chain vs per transport
> domain) and the bond's asset and sizing are therefore moot; if a later
> change can create an incumbent, #2387 reopens with exactly those two
> choices. The sentence above is kept as the design's original reasoning,
> not as a live requirement.

> **SUPERSEDED — one funded day per remittance (#2821, owner decision
> 2026-10-25).** The refusal half 3c-1 shipped is retired with it. A
> remittance funding several days landed as one epoch shared by them, and
> 3c-1 withheld that epoch while more than one listed day was arrived and
> open. A day closes only when every entry covering it has claimed past it,
> so an entry spanning two listed days waited on itself: the epoch could pay
> its first day only once that day was closed, and the day closed only once
> the entry had been paid. The protocol two-chain Anvil suite found it
> (#848, PR #2825): every multi-day remittance stranded the rewards of any
> loan open across it.
>
> The fix is at the source. The canonical chain funds ONE day per remittance
> (`TRANSPORT_DAY_FANOUT_CAP = 1`, enforced on the send and on its fee
> quote); close-only days may ride along, since they never reach the
> destination's list. On the mirror the contest gate and the necessity tier
> are removed: with one funded day per send neither can be reached. Any
> epoch listing more than one day, which only a source breaking the rule
> could send, is admitted and withheld for good (`GATE_MULTI_DAY`), counted
> as `withheldMultiDay`, and never drawn, staged or pending. No
> contested-allocation machinery is planned, so 3c-2 and 3c-3 are retired
> rather than held, and #2387 has no case left to reopen for.
>
> The d6 wire still carries a chunked, rooted day list sized for many days.
> Collapsing it to a single inline day is a separate simplification,
> tracked as #2828.

> **LANDED — #2828, the inline-day wire (d8).** The budget wire carries its
> ONE funded day as a word: `(tag, dayId, total, remitId, remitter,
> recycledShare, intendedEra, dayWholeFresh, dayWholeRecycled)`. Days the
> remittance only closed stay in the canonical reservation (`dayIds`, with
> the immutable `fundedDayBits` naming the funded one) and never travel. The
> receiver moves to generation 9 and refuses d7, like every older shape, by
> name.
>
> The mirror does at arrival what used to be a second, permissionless call.
> In one transaction the ingress records the packet, stamps its day
> (`IngressPacketDayStamped`), records the part, and, on an activated
> custody, admits the epoch with that day and links it into the day's
> arrival order (`arrivedAt`, then batch id). It then counts the part toward
> the day's delivery record on both paths, so a pre-activation delivery lands
> its day the same way. Linking walks back from the day's tail, stops at the
> passed prefix, and is bounded at 128 nodes (`TransportIndexWalkExceeded`):
> a delivery that would need more is refused and stays re-executable. Only
> epochs of one day landing out of arrival order can come near the bound,
> which in practice means same-second ties. A non-tail placement goes on the
> late chain staging already reads.
>
> Removed with the step it served: the chunk index and the no-epoch proof
> routes, the placement hints, the per-delivery index cursor and chunk
> bitmap, the incomplete-index and multi-day withholding gates (and
> `withheldMultiDay` from the coverage view), the per-delivery proof view,
> the day-list views, the paged park, and their errors, events and
> selectors. `RefreshAllFacetsInPlace` lists the d7 ingress among the
> retired signatures. Parking a remainder is one call once its day is proven
> closed. The destination gas budget is re-derived from the new ingress,
> which now carries the link and the part count (figures on the constant).
> The change breaks the storage layout, acknowledged in `breaks.ack.json`;
> like the rest of slices 2 and 3 it reaches a chain only by fresh deploy.
>
> One follow-up is worth recording. Ordering the day list by an admission
> sequence rather than `arrivedAt` would make every link a tail link. The
> ingress could then never hit the walk bound, and the late chain could go.
> It is left out here because staging's deadline arithmetic reads the late
> chain.

**Transport epochs PR 3d — the d6 wire.** The new wire version embedding a
Merkle root over fixed-size chunks together with the authenticated extent,
the indexed materialization pages verified against it, **and the INTENDED
ERA the packet was dispatched in** (review r3). The compact admission for
the OLD wires is 3b's (above), so 3d changes no admission a live packet
depends on; it is what lets the dispatch cap move. After 3b.

> **LANDED — 3d-1 / 3d-2 (in #1566 PR 1).** As planned: the rooted wire
> carries a root over fixed-size chunks of the day list, the authenticated
> extent (capped at 256 chunks) and the split; chunks are indexed
> permissionlessly, each proven against the root, once (a bitmap), each of
> its fixed length; the flat-hash page and the rooted route refuse each
> other's batches; every ordinary remittance moved onto the rooted wire
> (3d-2), its send and its quote sharing one builder. Two things differ
> from the plan, both named by the PR 1 pre-open review:
> - **The era word is the DESTINATION's era** (owner decision 2026-10-12,
>   option 1; the PR 1 review's P1). Eras are numbered per chain, so the
>   pre-registry constant PR C left in place would have quarantined every
>   rooted remittance to a mirror whose role had changed. Each mirror's day
>   report now carries its live custody era (a fourth report generation,
>   B4, on the existing downgrade ladder), the canonical chain keeps the
>   highest era each chain reported, and every rooted remittance — and its
>   quote — is stamped with it.
> - **The destination gas budget is derived, not matched.** The 300,000 the
>   send declared (matched to the buyback receiver) was below even the typed
>   ingress; the budget is now the measured ingress of both wires, cold and
>   over the widest list, plus a reserve for the receiver's own work, and two
>   gas cells pin it.

- **The intended era is why 3d is a PR C dependency, not a loose end**
  (review r3). PR C's receive ingresses are specified to validate a
  packet's intended era against the live one and route a mismatch to
  retry or quarantine — and no wire before d6 carries an era at all, so
  after PR C unfreezes role changes there would be nothing authenticated
  to validate for an ordinary remittance dispatched in one era and
  arriving after the next transition. §5c already states the consequence
  for the era-less shapes: a rejected d2 packet cannot be routed after
  reattachment, which is why every detachment requires the d2 lane
  DRAINED AND FROZEN first. That rule stands for every era-less wire and
  is what makes the window safe until d6 replaces them. So: 3d lands
  BEFORE PR C's unfreeze, and until every live lane speaks d6 the
  drain-and-freeze precondition is what a role transition relies on —
  never a validation the frame cannot support.

*Order and dependencies.* 3a first (small, dark, no dependency; it records
what 3b will need of every packet that lands meanwhile). 3b before PR C
(PR C's intended-era validation on the receive ingresses consumes the
epochs, and 3b's era interface is what PR C widens). 3c and 3d both before
PR C's UNFREEZE: 3c because a late legacy packet after a transition is
exactly the contended case, 3d because the intended-era validation PR C
promises has nothing authenticated to read until d6 carries one, and
because the dispatch cap cannot move before it. Role changes stay frozen
throughout the family, and every era-less lane keeps §5c's
drain-and-freeze precondition for as long as it is live; nothing here
touches the era registry, which is PR C's.

*What stays out.* The era registry and the carry-forward (PR C); the
parked-message lane for legacy broadcasts (§5c: state-bearing, not
transport material — it belongs with PR C's role transitions); the M7
ceremonies.

**Slice 4 PR C — the era-bound carry-forward (role transitions), after
closure 2's cutover PR.**

> **LANDED — C-1 … C-5 (in #1566 PR 1), with these departures from the plan
> below.**
> - **The registry** keeps, per era: the holder row, the days proven closed,
>   the opening deficit, the boundary day,
>   the opening time, the staged holds on the row, and the terminal flag.
>   A role change carries the LIVE ROW — the custody — into the retiring
>   era's row and levels the delivered counters; a deficit is carried as the
>   new era's opening deficit, covered first by its first credit.
> - **No liability counter, and no manual step** (owner decision 2026-10-12:
>   "things should not rely on manual updates and checks"). An era is FINAL
>   when every day of its span is proven closed by the per-day closure proof
>   (3b-ii-B, counted into the era of the day; anyone may run it) and nothing
>   staged holds its row. Its row then releases to the live baseline under
>   the deficit split, or into pending surplus while Detached (drained once a
>   role is active). It does not wait on packets awaiting classification — a
>   closed era owes nothing, and a packet's later exit routes by its era
>   (below) — nor on the parked-broadcast lane.
> - **No backfill at all.** Every packet recorded before the registry existed
>   is era 0 — no era opens before the registry does — so there is nothing to
>   assign and nothing for an operator to attest; C-5's backfill, its count,
>   the open-classification count of C-3 and the role freeze it lifted are
>   removed (their storage fields stay, retired, for the append-only
>   layout). **3b-ii-B must still never deploy without C-1**: a day proven
>   closed before C-1's counter exists is never counted, and the stamp
>   cannot be re-proven. Both ship in PR 1 — a deploy invariant.
> - **Every packet is stamped with its era, and every exit routes by it**
>   (owner decision 2026-10-12). A rooted delivery belongs to the era it was
>   sent for; a retired-era delivery is not held inert — it opens its epoch,
>   the design's separately backed, consumable home. A classification or a
>   compensation credit goes to the live baseline for a live-era packet, into
>   the retired era's row (counted as delivered and levelled at once) for an
>   unclosed one, and where the release went for a closed one; a demotion
>   takes its credit back from there; a reconciliation entry is correctable
>   only in the era it was made in. The queues stay keyed by era 0, so the
>   known-era guard stays at era 0.
> - **A rooted remainder's release is the operator's.** The released-
>   remainder acknowledgment remains the operator's disposition (the
>   ratified closure design); nothing about an era waits on it.
> - **Changed by the PR 1 review.** A day proves closed once the fold has
>   reached it — the chain's own day close is not a condition, since the
>   canonical chain may finalize a day the chain never closed itself and a
>   detached mirror cannot close one, and such a day would have held its
>   era, and every token rotation the era's row blocks, for ever (the
>   rotation runbook now names the era rows). The day→era lookup is a
>   binary search, so a deep registry never stalls a claim.
>   An era release or a surplus drain is tallied as a RE-CREDIT, so the
>   counted-funding view still reconciles against what Base sent. The
>   cutover version is 4 — and 5 since the held-apart custody row (#2489
>   r4): the claim reaches a new custody selector, so a cut that refreshed
>   the claim consumer without the custody facet must not certify.

- An era registry: the current era id; per era, a holder row, an outstanding
  LIABILITY counter and an OPEN-CLASSIFICATION counter (§5c: two counters, two
  obligation classes, one terminal condition), and a terminal flag.
- `_retireDeliveredResidualOnRoleChange` re-keys `max(received − paid, 0)`
  into the retiring era's holder row on EVERY effective role change (entering
  `Detached`, and both direct transitions `setIsCanonicalRewardChain`
  permits) and carries a negative residual as an opening deficit on the new
  baseline.
- **Every attribution-only credit runs through the deficit split** (review
  r1): the era-terminal transfer (writer 2 of 3) and the delayed
  pending-to-live credit (writer 3 of 3) route the deficit-covering portion
  into RESTITUTION and allocate only the excess above the deficit to LIVE
  FRESH, exactly as §5c's ingress rule states — an unconditional release into
  live headroom against `paid > received` closes the deficit and strands the
  tokens at the next transition.
- Claims and sweeps decompose their fresh need PER ERA. A single stamp at
  entry creation cannot do this (review r2): an entry's day window can stay
  open across a transition, and days accrued after it belong to the new era.
  So the registry records each era's BOUNDARY DAY, and pricing splits an
  entry's day range lazily at those boundaries — every day is attributed to
  the era that was live on it — with each era's debit capped by the need
  accrued in it, the era row consumed first and the excess falling through
  to live headroom; rows 2 and 6 record a paid delta only for the
  fell-through portion; executability and the sweep allowances take
  `eraBalance + liveHeadroom` after the matching transport-epoch balance.
- **The receive ingresses get their intended-era validation here** (review
  r1): `onRewardBudgetReceived`, `onCompensationBudgetReceived` and the other
  value-bearing receive paths validate the packet's intended era against the
  live one and route a mismatch to retry or quarantine rather than crediting
  the wrong era — a remittance in flight across a Mirror→Canonical transition
  or a detachment must not land in the new era and then fail its mirror-only
  acknowledgement. This uses the cutover PR's transport epochs, which is the
  dependency that places PR C after it. **And every packet ingress after the
  backfill stamps the packet's era and increments that era's
  OPEN-CLASSIFICATION counter at arrival**, paired with the decrement at
  classification finality (review r2) — the backfill initializes the counter
  for history; the ingress maintains it from then on, or an era could
  terminalize ahead of a packet that later has no valid era balance to credit.
- **The paused, paginated backfill assigns BOTH obligation classes** (review
  r1) — every pre-upgrade `rewardEntries` row AND every already-arrived,
  not-yet-finalized packet from the cutover PR's registry — to ONE
  conservative bootstrap era, initializing both counters; role changes and
  terminalization stay gated (the PR-B freeze) until this finalizes. **The
  LIABILITY counter is initialized from each entry's genuinely OUTSTANDING
  component only** (review r2): `rewardEntries` is append-only, so a
  processed row is stamped but contributes nothing, and a partially swept
  entry contributes its unfinished remainder — counting terminal rows would
  make the bootstrap era's liability permanently non-zero and strand its
  surplus.
- Terminal disposition: an era releases its surplus only when its two counters
  read zero AND its parked-broadcast lane is empty (review r2) — a legacy
  state-bearing broadcast parked for retry is neither a reward-entry
  liability nor a classifiable packet, and a retry after release could
  install new day obligations into a finalized era; the lane must be drained
  or tombstoned first, or the era stays open. The release runs through the
  deficit split above, to live headroom or — while `Detached` — into the
  PENDING SURPLUS row (not RECOVERY; review r2) drained later by writer 3.
  Crossing the expiry horizon is not a terminal; a recorded absorption is.
- Tests: transitions in both directions; per-era decomposition against a
  mixed claim; terminal release through the deficit split, to live and to
  pending; the backfill's completion proof over both classes; the
  intended-era rejection on each receive ingress; the `Detached` bound at
  zero with era rows still consumable.

> **3b-ii-A2 design — STAGING (scouted 2026-09-22, after 3b-ii-A passed
> its fifteen-round review cap; PR #2276, root arrests recorded in
> #2296; revised on Codex #2297 r1, which found the first draft's
> settlement rule contradicting itself and its staging record
> under-specified; on r2, which found the record's lifecycle
> unaccounted between pages and its seam ungated; and on r3, which found
> the domain resolving before it was whole and staged legs paid across a
> revised cap; on r4, which found the domain without a lifecycle of
> its own; and on r5, which found that lifecycle's edges — its cutoff,
> its caps, its revalidation and its reach — unstated).** A1 shipped the draws with every day settled inside
> the call that priced it. A2 adds what §5c's machinery calls staging: a
> day that cannot be settled in one call keeps what it drew,
> obligation-bound and UNPAID, until the call that can. This note opens
> with what the owner decides, then states the mechanism read off A1 as
> built, the host it must land on, the storage it appends, and the proofs
> it carries. Nothing here is code; every mechanism names the A1 site it
> changes. One rule governs everything below and is stated once here:
> **staging never settles.** A staged amount is debited from its batch
> and credited to no one; the obligation's day pays out, persists and
> exhausts its batches only in the call that finds the WHOLE day covered,
> and until then nothing is half-paid — the first draft's "settle at once
> what it could stage" (r1 P1) is withdrawn.
>
> *What the owner decides first.* Eleven questions — six carried from the
> 3b-ii scout, four from #2296, one from the A1 blueprint's own A2
> assignment. A2 proceeds on the recommendation beside each absent a
> different answer.
>
> 1. **Contested allocations, A1's reading — and the grandfathering rule
>    A2 needs the owner to ratify.** A1 reads an allocation as contested
>    only when another obligation's STAGING REFERENCE stands on the
>    batch, which A1 — with no references — never sees, so every A1 draw
>    settles at once; the wider reading (any other listed day not yet
>    proven closed) deadlocks every multi-day batch until 3c. A2 is the
>    release that CREATES references, so in A2 the test becomes real: a
>    batch another obligation has staged against is contested for a
>    second stager. Recommendation: A2 keeps the narrow reading and, on a
>    contested batch, STAGES against the unreferenced remainder only — it
>    never displaces a standing reference, which is 3c's challenge — and
>    the day stays staged, with no settlement effect, until the whole day
>    is covered (r1 P1: a partial settlement would credit a partial payout
>    and mutate counters before the obligation is complete). That leaves
>    two records referencing one batch, and the ratified rule above —
>    contention re-checked at final settlement, an allocation that has
>    ACQUIRED a competing known obligation unwinds — would, read
>    literally, unwind the EARLIER record when the later one staged the
>    remainder, or deadlock both until 3c (r2 P1). A2 therefore states an
>    explicit ASYMMETRIC rule and asks the owner to ratify it as a
>    departure: **first staged wins, per batch.** An allocation, once
>    staged, is never contested by a reference established after it; a
>    later stager takes the unreferenced remainder and is likewise
>    grandfathered against anyone later still; the final check at
>    resolution verifies only that the record's OWN references stand
>    (none unwound, none displaced). Needs-based reordering between two
>    staged records — the case the ratified rule was written for — is
>    exactly 3c's challenge, and A2 does not attempt it.
> 2. **First caller wins, stated with its cost — and what A2 does and does
>    not change about it.** Until 3c a draw that settles at once on a
>    batch that a second, less flexible obligation was the only feasible
>    claimant of strands that obligation, and once the value is PAID
>    nothing on the ledger refers to it: 3c challenges STAGED allocations,
>    so a settled draw is beyond its reach (r1 P1: the first draft claimed
>    the second obligation's reference would be "on record", which is
>    false when the first claimant fitted in one call and left no
>    reference behind). What A2 changes is narrower and stated exactly:
>    an obligation that has PREPARED — staged ahead of its settlement, by
>    anyone, since preparation is permissionless — holds references, so a
>    later one-call claimant sees the batch contested and takes only the
>    unreferenced remainder. First CALLER wins becomes first PREPARER
>    wins for obligations that prepare; an obligation that neither fits
>    one call nor was prepared remains strandable by a one-call claimant
>    until 3c. The alternative — hold every potentially contested
>    allocation in staged form until 3c can reorder it — is the wider
>    reading, rejected for the deadlock above. Recommendation: accept the
>    cost as bounded by preparation being permissionless, and say so in
>    the operator runbook.
> 3. **The cross-chunk case.** A1 persists no allocation across
>    settlement chunks, so an early chunk can spend a scarce shared epoch
>    on a leg the live sources could have paid and leave a later chunk
>    short. The first draft claimed A2 fixes this by changing only the
>    deferral; it does not (r1 P1) — an early chunk that is fully covered
>    would still settle at once. The remedy the scout named — persist the
>    full-domain decision — needs every chunk of a multi-chunk domain to
>    be STAGED rather than settled until the whole domain is priced.
>    Recommendation: a claim whose domain fits one chunk settles at once,
>    unchanged; a claim whose domain spans more than one chunk stages
>    every chunk's day allocations (the same records, one per day) and
>    resolves them, paginated, once the last chunk is priced — so the
>    decision is persisted, unpaid and challengeable for exactly the
>    population the cross-chunk case concerns, and the one-chunk majority
>    pays nothing for it. This needs a cursor of its own (r2 P1): the
>    claim's settlement cursor advances only when a day is PERSISTED,
>    which the staging pass withholds until the last chunk, so without
>    one the next call would start at the same unpersisted day forever.
>    A2 adds a per-claimant-side DOMAIN PREPARATION cursor and a
>    committed extent (the domain's entry set and its last day, fixed
>    when the staging pass begins); the staging pass advances the
>    preparation cursor day by day, the settlement cursor stays where it
>    was, and the resolution pass walks the staged days from the
>    settlement cursor to the committed extent, persisting each as it
>    resolves. The domain resolves as a UNIT (r3 P1), through a
>    lifecycle of its own (r4 P1): STAGING, until every day in the
>    extent has its transport legs staged; then, once 3c lands, its
>    challenge window; then RESERVING — a domain reservation cursor
>    walks the extent's days, at most a bounded number per call, moving
>    each day's residual legs from the live sources into the resolving
>    row, with no payout anywhere until the cursor reaches the extent
>    (r4 P1: a per-day coverage test would let two days count the same
>    ten tokens of live balance, the first reserving and paying it and
>    the second failing after the first's scarce allocation had become
>    irreversible); then RESOLVING, in which each record runs its batch
>    pages and pays on its last page, safe because every day's funding
>    is now held; then CLEARED. Four edges of that lifecycle are rules,
>    not implications (r5 P1 ×4). **The cutoff:** leaving STAGING
>    freezes the domain's transport set — a batch that materializes
>    after it is not this domain's, is never discovered by it, and stays
>    in its epoch for the next obligation exactly as a wide day's value
>    does today; the transport-first order the design promises is
>    transport listed BEFORE the cutoff, stated so, since no phase
>    transitions back to STAGING. **Revalidation:** the transition out
>    of STAGING first re-reads every record's commitment against its
>    entries' CURRENT lifecycle — an entry forfeited, liquidated,
>    defaulted or expired since preparation makes its record STALE: its
>    staged destination split no longer matches what the live primitive
>    would route, so the record is unwound (anyone may, at once, with no
>    deadline to wait for) and the newly applicable operation proceeds
>    afresh; the stale record is never repriced in place, and nothing
>    it held was vested, because staging never settles. **The caps:**
>    RESERVING reserves the ACCOUNTING headroom as well as the money —
>    the day's fresh legs against the pool budget (the 69M/D1 term) and
>    the loan-side reward cap, held per domain and debited from the cap
>    counters at reservation, consumed by the day's persistence at
>    resolution and released exactly on teardown — because those
>    counters are persisted only when a day settles and two domains
>    reserving disjoint money could otherwise both count the same
>    headroom. **The reach of the deadline:** it ends at the RESOLVING
>    transition; a domain in RESOLVING is IRREVOCABLE — fully funded,
>    fully reserved, with no deadline, never unwound, only continued,
>    permissionlessly and in bounded pages, until CLEARED. A domain
>    whose reservation cannot complete — a day whose live sources or cap
>    headroom cannot bear the debit — stops in RESERVING with what it
>    holds, subject to the domain deadline and teardown below, and pays
>    nothing. So an early day's scarce allocation is never paid while a
>    later day is still short, and a domain with one short day stays
>    whole. The
>    committed extent is a SNAPSHOT, not a comparison against the
>    claimant's changing set (r3 P1): an entry that accrues after the
>    staging pass begins is simply outside it and queues for the next
>    domain, and the domain finishes over its snapshot even while a
>    many-page resolution is running. The mismatch refusal is for a
>    caller asking to stage or resolve a DIFFERENT obligation on a day
>    that carries a record — a sweep of an entry inside a staged claim
>    set, a claim over a set that differs from the record's — never for
>    an append. Persisting the decision is the hook, not the
>    reallocation: a later chunk found short leaves the staged records
>    standing for 3c or for the live sources to catch up, and it is the
>    owner's call whether that trade is preferred to the explicit
>    "cross-chunk guarantee deferred to 3c" alternative, which A2 would
>    then record rather than resolve.
> 4. **The closure proof as B's mechanism.** Unchanged by A2; B proceeds
>    as recommended. A2 adds one closure fact B relies on: a day with a
>    standing staging record is not closed, and a batch with a standing
>    reference is neither parkable nor retirable.
> 5. **The sanctions exception.** A single flagged claimant on one listed
>    day holds a whole batch's release indefinitely. A2 answers HALF of
>    it by construction: a flagged stager's record reaches its deadline
>    and anyone unwinds it, so their STAGED value returns to the batches
>    and no longer holds a neighbour; their ENTRY still stands, and
>    whether B may stamp such a day closed over it with a write-off
>    recorded remains the owner's question for B, unchanged.
>    **Resolved (owner 2026-10-02):** a confirmed flag forfeits the
>    entry through the permissionless owner sweep, so the ENTRY half
>    closes too; no stamp-closed-with-write-off exception is taken.
> 6. **Replacement funding.** Exists only for that exception's recorded
>    surviving liability, consumed by the write-off record and never by a
>    draw (resolved with item 5: the exception is not taken, so there is
>    none). A2 changes nothing here; a replacement packet is never staged
>    against.
> 7. **The split's flexible-leg tie (#2296 item 1).** A1's split spends
>    in plan order with the suffix reservation; its remaining tie sends
>    a flexible unit fresh first, which can consume a later, wider epoch
>    where an earlier one would do. Recommendation: A2 restates the tie
>    as "the leg whose next capacity in the suffix comes LATEST" — the
>    earliest later capacity is consumed, the later preserved — and
>    carries the cut-bound proof with it. It is a change to one pure
>    function the epoch facet hosts; no settle facet moves.
> 8. **The pre-list conversion (#2296 item 2)** and **9. keep or delete
>    the pre-list path (#2296 item 4)** are one decision. No chain runs
>    3b-i's array-only index: the epoch facet is in no deployment
>    artifact and the live Base Sepolia loupe routes none of its
>    selectors (2026-09-22). If the next testnet refresh deploys 3b-i and
>    3b-ii together, the path never fires and A2 DELETES it — the array
>    stays as the membership count, the array-mode reads, the conversion
>    state and the catch-up entry go, and item 2 is moot. If 3b-i may be
>    deployed alone first, the path stays and A2 fixes item 2 by marking
>    every array-passed member as passed at conversion and letting the
>    scan skip passed nodes wherever they sit. Recommendation: delete;
>    deploy 3b-i and 3b-ii together.
> 10. **Preview by execution (#2296 item 3) — for the callers that can
>    make a CALL, and only those.** Nine of A1's fifteen rounds were the
>    dry run mirroring a live side effect through its overlay. Staging
>    adds a fourth side effect to mirror (the record), which is the point
>    to stop mirroring: run the preview as the real settlement inside a
>    frame that reverts at the end and returns its result in the revert
>    data. That frame WRITES before it reverts, so it cannot run under
>    STATICCALL — a static context propagates into nested calls and the
>    first store faults before the deliberate revert (r1 P1). The ratified
>    A1 hosting reaches the dry run, the domain pass and the domain probe
>    on the read-only view facet by staticcall, so this is a caller
>    migration, stated per site: the claim's own domain pass and the two
>    sweeps' executability gates run inside state-changing transactions
>    and move from staticcall to a self-CALL — the committing walk itself,
>    not a captured revert, as below;
>    off-chain previews reach the same entry through `eth_call` on an
>    entry declared state-changing (a top-level `eth_call` may write and
>    revert), which the app's read path already tolerates through
>    simulate-style reads; and every STATIC consumer — the lens's
>    armed-need view, row 13's executability predicate, any `view`
>    function or external contract reading through the loupe — keeps a
>    read-only path, which after A2 is row 13's own design: the O(1)
>    prepared-coverage read — the obligation's STAGED legs, plus at most
>    the one batch at the day's cursor, applied through the two-leg
>    allocation before the drought checks — not a simulated walk. It
>    counts nothing it would have to scan for (r3 P1: a day whose
>    coverage is spread across several visible batches cannot be summed
>    in O(1), and no per-day aggregate can be maintained without
>    touching every day a batch lists on every mutation), so it is
>    conservative — never over-counting, reading a wide unprepared day
>    as not yet executable — and preparation, which is permissionless,
>    is what makes such a day read true. That is row 13's own rule:
>    prepare until covered, then the clock and the sweep see it. The
>    revert-at-end frame is for OBSERVATIONAL callers only — the
>    off-chain preview and the domain probe, which ask and keep nothing.
>    A state-changing caller that ran the walk in a captured revert
>    would roll back every staging write the walk made and then have to
>    run it again (r2 P2), so the claim's domain pass and the sweeps'
>    gates do not preview at all: they run the ONE committing walk —
>    stage or settle, normal return — and read its result; the same
>    function, called without the flag. That is the "one walk" the
>    mitigation names, and it is why the on-chain path pays no double
>    gas; the roughly double cost falls only on an observational call
>    that is then followed by the real one. The consequence is a
>    specification change for the static armed-need figure, which
>    becomes prepared-plus-visible coverage rather than a walk's
>    simulated draw. Recommendation: take it in A2 on those terms, with
>    the per-site migration list above as the PR's checklist; the
>    alternative is to keep the overlay for the static surface only,
>    which keeps the mirror and its finding class alive for one caller.
> 11. **The whole-window legacy-slice draw the A1 blueprint assigned to
>    A2.** An active mirror can receive an untyped old-wire remittance
>    listing a pre-`D*` day; 3b-i opens an epoch for it; the obligation
>    is a PRE-ARMING legacy slice, priced whole-window in O(1) off the
>    cumulative curves with no per-day loop for the day primitive to hook
>    (blueprint, rows 1 and 5). The first draft left it out (r1 P1).
>    Recommendation: A2 carries it as its second draw path, shaped as a
>    preparation: permissionless and paginated over the slice's window at
>    a bounded number of days per call, each day's need read by
>    differencing the cumulative curves, each day read through the
>    per-day list (one storage read where no batch lists it, zero under
>    the no-batch-admitted short-circuit), and each listed day staged
>    against its batches into the same record shape keyed by the slice's
>    identity; the slice's settlement then consumes its staged coverage
>    before schedule or era funding under every role, exactly as row 13
>    requires of prepared coverage. The slice is a DOMAIN in the sense
>    of question 3 (r4 P1): it is priced and persisted whole-window with
>    no per-day loop, so its day records cannot be paid one at a time
>    without leaving its processed marker behind them — a retry would
>    price already-paid value again — and cannot be consumed all at
>    once without the unbounded walk pagination removed. It therefore
>    carries the domain lifecycle: a slice-level record with the
>    preparation cursor over the window, a committed extent (the window
>    and the entry), the reserving phase, a CONSUMPTION cursor for its
>    resolution and aggregate four-figure totals accumulated as each day
>    record resolves into the resolving row; the slice's whole-window
>    persistence and payout fire exactly once, from the aggregates, when
>    the consumption cursor reaches the extent, and the processed marker
>    moves only then. The alternative is to rescope: name
>    the population and record that it waits on B's release, with the
>    fund-liveness consequence that a well-backed legacy obligation on a
>    mirror stays unpaid until then.
>
> *The mechanism, read off A1 as built.* A1's unit is the DAY inside
> the settlement call: `processUserSideDay` prices a day's two legs
> against the epochs through `callTransportAllocateForDay` (a staticcall
> to the epoch facet), the settle wrapper draws exactly those legs
> through `callDrawTransportForDay` (a call), and the day is persisted
> with a `DayCharge` whose transport figures are FOUR — user and
> treasury destination, each a fresh and a recycled leg. A day the
> window cannot cover, or the transaction's write budget cannot afford,
> DEFERS: nothing drawn, the walk ends, progress kept. A2 changes the
> deferral, adds preparation and the legacy path, and leaves a covered
> one-chunk day exactly as A1 settles it.
>
> - **The staging record and its key.** One record per settlement
>   obligation-day. Its key is the obligation's identity — claimant,
>   side, day — and the record carries an immutable COMMITMENT to what
>   was priced: the entry set the day was priced over and the operation
>   (claim, forfeit sweep, expiry sweep). The same claimant-side-day is
>   reached by an aggregate claim over several entries and by either
>   one-entry sweep, so the triple alone is not an obligation (r1 P1); a
>   caller whose entry set or operation differs from the standing
>   record's is refused, and its exits are the record's own — settle it,
>   or unwind it past its deadline. The record holds the priced day's
>   four transport figures as staged (user fresh, user recycled,
>   treasury fresh, treasury recycled — the destination split is a
>   staged fact, not something recomputed after lifecycle state has
>   moved; r1 P1), the list of batches staged from with each batch's
>   packet id and per-leg amounts (§5c's non-locking provenance), an
>   authenticated CONTINUATION point — the plan position after the last
>   batch staged, so a retry resumes the day's scan there and never
>   rescans the staged prefix (r1 P1) — together with its position in
>   the day's LATE CHAIN, a resolution cursor, the opening time (its
>   preparation age) and its deadline. The continuation is not a stable
>   position by itself (r3 P1): the plan orders by fewest listed days
>   and then arrival, and a late epoch can sort before a saved position,
>   which a plain resume would skip forever. The day index already
>   presents a late epoch at the window's first place for the DAY cursor
>   (A1 round 11); A2 makes that reachable from any record by keeping,
>   per day, a chain of late insertions in arrival order beside their
>   sorted place. A resume first walks the late chain from the record's
>   stored position — bounded by the epochs that arrived since its last
>   page, within the scan cap — and only then continues from the
>   continuation point, so nothing inserted ahead of it is missed and
>   nothing behind it is rescanned.
> - **Staging debits, per component.** Staging moves a batch's balance
>   into staged form and credits no one. Each batch carries
>   `stagedFresh` and `stagedRecycled` — not one aggregate figure (r1 P1:
>   two stagers reading `consumedFresh == 0` against a five-fresh cap
>   could each stage five) — and every COMPONENT read is net of both
>   consumed and staged: fresh room is the cap less consumed fresh less
>   staged fresh, likewise recycled. The AGGREGATE available to a new
>   stager is the post-debit `balance` itself — the staged terms are
>   disjoint from it in the identity and are not subtracted again (r2
>   P1: staging five of ten leaves five in balance and five staged, and
>   the first revision's "balance less both staged components" would
>   have read that as nothing available). The batch identity gains the
>   two terms: `admitted == balance + parked + debited + consumedFresh +
>   consumedRecycled + consumedBeyondCaps + stagedFresh +
>   stagedRecycled`. The packet's identity is untouched until resolution
>   (its exit `drawn` is a resolution fact) and the custody row moves in
>   resolution, page by page, as the next bullets state.
> - **Staging waits for the type.** A staged leg is a component claim
>   on a batch, so it can be made only against caps that are final. A
>   batch whose packet still awaits its split attestation — a new-wire
>   packet the source has not yet attested — is DRAW-ONLY: a one-call
>   settlement may take from it exactly as A1 does, with A1's recorded
>   divergence if the attestation later disagrees, and no record may
>   stage against it until the attestation lands. A packet that carries
>   no attestation by construction — the old-wire legacy remittance,
>   classified locally — is typed by that classification and may be
>   staged against at once. The r2 revision instead let a staged leg be
>   resolved across a revised cap into `consumedBeyondCaps`; that would
>   have paid a fresh entitlement from authenticated recycled backing
>   and recorded the breach for B rather than preventing it (r3 P1), so
>   it is withdrawn. The attestation's reconcile keeps reading caps net
>   of prior classification (A1, round 9) and now also asserts that an
>   untyped batch carries no staged component — a non-zero figure there
>   is a bug, not a case.
> - **Deferred exhaustion.** Staging moves balance only. The leg
>   counters, the packet's `drawn`, the row release and the day's prune
>   all fire at settlement, exactly where A1 fires them — so an unwind
>   restores balance to batches whose cursors never passed them and
>   whose leg counters never counted them. The prune's exhaustion test
>   reads `balance == 0 && references == 0`: a batch that is
>   empty-but-referenced is not passed by any day's cursor.
> - **References.** Each staged batch carries a reference count; A1's
>   `packetBatchReleased` gate and the park entry refuse a referenced
>   batch; the last reference to resolve fires the retirement if the
>   balance is then zero. This is the fact B's closure proof reads.
> - **What a deferral does in A2.** A cap-hit deferral stages what the
>   window offered (the plan's legs, from the same split) instead of
>   drawing nothing, records the continuation point, and the day stays
>   open; a budget deferral stages nothing for the day it stops on (the
>   budget is spent) and keeps the earlier days as they were — settled if
>   the domain fits one chunk, staged if it does not (question 3); the
>   walk ends either way. The next call resumes from the record: it
>   re-prices the day with the staged legs as prepared coverage, scans
>   from the continuation point for what is still missing, and stages
>   that too. A day is COVERED when the staged legs plus what the call
>   can add — from the window and from the live sources — meet the
>   priced need; only then does the day RESOLVE.
> - **Resolution is paginated, and so is the unwind.** A day may span
>   arbitrarily many batches and a record may accumulate them over many
>   calls, so the settlement cannot be one atomic walk over the whole
>   record (r1 P1). Resolution is a monotone, permissionless walk over
>   the record's batch list, at most the scan cap per call, firing each
>   batch's deferred exhaustion (leg counters, packet `drawn`, reference
>   decrement, retirement if empty) and advancing the resolution cursor;
>   the day's payout, row release and persistence fire once, in the call
>   that resolves the last batch, atomically with it. A day is covered by
>   staged transport AND the live sources for its residual — delivered
>   headroom, the recycled bucket, the era balance — and those are not
>   the record's until reserved (r3 P1: another claim or sweep could
>   consume them while the pages run, and the last page would overdraw
>   or revert with transport value already in the resolving row). So
>   resolution's FIRST act, before any irreversible batch page, is to
>   move the residual legs from their live sources into the resolving
>   row atomically — headroom debited, bucket debited, era balance
>   debited — and a day whose live sources cannot bear that debit at
>   that moment is not covered and does not begin. That is the rule for
>   a STANDALONE record — a one-chunk day, a sweep's day — and the
>   standalone record has the domain's edges in miniature (r5 P1): its
>   cutoff is that first act; once 3c lands, a contested standalone
>   record passes the same bounded challenge state before its first
>   irreversible page, so a first-prepared standalone allocation cannot
>   settle ahead of a needs-based reallocation; its commitment is
>   revalidated against its entries' current lifecycle in that same
>   step, a stale record being unwound rather than repriced; and its
>   reservation takes the pool and loan-side cap headroom with the
>   money. A record inside a committed domain reserves nothing on its
>   own and begins its batch pages only when the domain's RESERVING
>   phase has completed for every day (question 3), since a per-day
>   reservation would let two days of one domain claim the same live
>   balance (r4 P1). Between pages the
>   value is neither in its source row nor with a recipient, so it has
>   a row of its own (r2 P1): each page moves the batch's staged
>   components out of the packet's `Unclassified` row into an explicit
>   RESOLVING custody row held against the record, and increments the
>   packet's `drawn` by the same amount, so the packet identity holds at
>   every page (`Unclassified` held + returned + drawn, with drawn now
>   counting resolving value) and the row identity holds too
>   (`Resolving` == the sum of every record's resolved-not-paid
>   figures); the last page moves the `Resolving` row to its
>   destinations — the four figures, one aggregate each — which is
>   constant work because the record carries the totals. A record in
>   resolution can be neither staged against nor unwound. The unwind is
>   the same walk in the other direction — each call restores a page of
>   batches' staged components to balance and decrements their
>   references — and a record in unwind can be neither staged nor
>   resolved. Nothing is ever half-paid: the payout is the last step of
>   a resolution that, once begun, only completes.
> - **Eligibility can change between pages, and the last page never
>   reverts for it.** Resolution revalidates the claimant's eligibility
>   before its first page commits anything irreversible, and again on
>   the last page; a claimant flagged by the sanctions oracle between
>   the two does not trap the record (r2 P1: a refused payout after
>   earlier pages consumed counters and released references would leave
>   a record that can be neither finished nor unwound). The last page
>   pays a claimant whose flag is confirmed nothing: the user figures
>   join the day's treasury forfeit legs into the recycle bucket as
>   forfeited reward (`StagingClaimantForfeited`), no loan-side cap, no
>   venue; while the flag is unconfirmed, or the oracle is down for a
>   holder of a committed flag (the #1123 marker), a page with a user share waits — bounded by the
>   confirmation window or the outage (owner 2026-10-02). "Confirmed" is
>   the chained-observation rule the owner forfeit sweep uses: the flag
>   observed by authoritative reads across a three-day window with no
>   gap over one day, under the same oracle, so the window bounds the
>   wait only while someone observes at least once per gap. A waiting
>   page records only the observation, pays and retires nothing, and is
>   retried, so the record is never trapped
>   and nothing is refused mid-walk; a delisting before the window
>   completes pays the claimant, and a page with no user share never
>   waits.
> - **Deadline, unwind, cooldown, priority.** A record in staging carries
>   a deadline derived from the WORK the day needs, not a fixed multiple
>   of the retry cadence (r2 P1: a day spread across more batches than a
>   fixed allowance of pages could scan would expire under honest
>   progress and anyone could unwind it forever). The day index records
>   how many batches list the day, so the pages a full scan needs are
>   known: the deadline is the opening time plus the cadence times that
>   page count plus a fixed grace, and it moves only UPWARD, only when
>   the day's list grows (a late epoch), and only to the figure that
>   growth implies — never by the stager's own action, so a stalled
>   preparer cannot extend its lease (the anti-renewal rule). A record
>   inside a committed domain carries the DOMAIN's deadline instead
>   (r3 P1): its own day may need one page while the domain needs many
>   chunk calls before it can resolve, so the domain's deadline is its
>   opening plus the cadence times the chunks the extent needs (known at
>   commitment) plus the pages its listed days need (known as each day
>   is reached) plus the grace, upward-only by the same rule, and every
>   record in the extent expires with the domain, not before it. Past
>   it anyone begins the unwind; a voluntary cancellation begins the
>   same unwind — while the domain is in STAGING or RESERVING; a domain
>   or a standalone record that has entered resolution is beyond the
>   deadline's reach and only completes (r5 P1: a teardown begun over a
>   resolving record could neither clear it nor decrement the count).
>   A domain's teardown is itself resumable and has a
>   bounded terminal condition (r4 P1): a domain UNWIND cursor walks the
>   extent's days at most a bounded number per call, each day's record
>   running its own paginated unwind and its reserved residual returning
>   to the live sources — by PROVENANCE, not by recomputation (r5 P1):
>   the reservation records what it debited from each source, the
>   eligible era balances era by era, the delivered headroom, the
>   recycled bucket, and the cap headroom, and teardown reverses those
>   exact debits, since the sources are separate ledgers whose balances
>   may have moved since; the domain keeps a LIVE-RECORD count,
>   incremented when a day's record is opened and decremented when a
>   record has fully unwound or fully resolved, and the claimant-side
>   committed extent is cleared exactly when that count reaches zero —
>   an O(1) test, no rescan. Until it does, no new domain can be
>   committed for that claimant-side, so a new domain never overlaps an
>   old one's references, and a wide cancelled domain cannot block later
>   claims for longer than its own bounded teardown.
>   The priority window after ANY non-settlement release is keyed to the
>   BATCH: the restored coverage is directly consumable by any competing
>   obligation, and by a competitor too large for one scan through
>   priority-mode staging — a reservation that debits the restored
>   coverage into staged form under the same conservation and unwind
>   rules, holds the batch's cursors and counts in its references.
>   Priority mode is NON-RENEWABLE per obligation and batch and FIFO by
>   preparation age, as §5c requires and the first draft dropped (r1 P1):
>   the ledger keeps a used-pair mark — one priority reservation ever for
>   an obligation on a batch, so an obligation whose reservation expired
>   unsettled is permanently ineligible there — and a per-batch waiting
>   queue of obligations that found the batch contested, appended in
>   preparation order and served oldest first at every burn. Stale
>   entries — obligations that resolved or unwound before their burn —
>   are skipped from a persistent head cursor, at most the scan cap per
>   call, and a call that spends its budget on cleanup alone still
>   advances the head (r2 P2: a long stale prefix must not make the
>   restored batch unusable in the one window the mechanism exists
>   for).
>   Without both, two prepared obligations under one controller
>   alternate unwind and priority-stage forever and the batch never
>   breathes.
> - **Contention.** A batch with a standing reference is contested for a
>   second stager, who stages against the unreferenced remainder only;
>   displacing a reference is 3c's challenge. Two obligations therefore
>   share a batch by staging disjoint amounts, neither can retire it, and
>   under question 1's grandfathering rule neither contests the other:
>   the final check at resolution is that the record's own references
>   stand, and no reference established later can fail it.
> - **Preparation.** Any caller may run the scan-and-stage machinery for
>   an obligation ahead of its settlement, accumulating staged coverage
>   across calls into the same record; row 13's predicate then reads the
>   O(1) result, which is the staged coverage and nothing a scan would
>   be needed for. A prepared obligation is what makes question 2's cost
>   bounded and question 10's static surface possible.
> - **The legacy slice.** As question 11: a second draw path, preparation
>   shaped, paginated over the slice's window, staging into records keyed
>   by the slice's identity, carried as a domain with a consumption
>   cursor and aggregate totals, and paid exactly once by the slice's
>   settlement — before schedule or era funding under every role — when
>   its consumption cursor reaches its extent.
>
> *The host.* A1 left `RewardClaimFacet` at 61 bytes of EIP-170 headroom,
> `RewardHorizonSweepFacet` at 223 and `InteractionRewardsFacet` at 868:
> nothing further can be inlined on the settle path. A2 therefore moves
> the settle wrappers' transport seam off those facets: the day
> primitive's draw-or-stage decision, the paginated resolution and unwind,
> preparation and the legacy path become entries on a new
> `RewardStagingFacet` (measured against the epoch facet's 5,087 bytes
> before deciding whether the epoch facet can host them instead), reached
> by ONE self-call carrying the day's four figures, and the settle facets
> lose the `callDrawTransportForDay` encode they inline today. Measure
> the encode before choosing (the round-13 lesson: a struct with arrays
> crossing a call is what costs); if the settle facets still do not
> shrink enough, the walk itself moves behind a self-call, which is the
> host split the design has planned since slice 4. With the walk hosted
> there, question 10's preview is the same function: the hosted walk
> commits on a normal return for the state-changing sites, runs with the
> revert-at-end flag for `eth_call` off-chain and for the domain probe,
> and the static surface reads the O(1) prepared coverage.
>
> *The seam's gate.* The mutating seam accepts caller-supplied figures,
> and a facet selector is reachable by anyone through the Diamond
> fallback, so it is gated to `msg.sender == address(this)` exactly as
> `completeOffsetInternal` and A1's own draw entry are (r2 P1: an ungated
> entry would let an external account fabricate an obligation or a
> destination split and move batch balances without the pricing path).
> The permissionless entries — preparation, resolution, unwind, queue
> cleanup — take an obligation key only and derive everything else from
> storage, re-pricing the day through the same primitive rather than
> trusting a figure from calldata.
>
> *Storage, append-only.* On `LibVaipakam.Storage`: the staging records by
> obligation-day key, each with its commitment, four staged figures,
> four resolved-not-paid figures, batch list with provenance,
> continuation point, resolution cursor, opening time and deadline; the
> per-claimant-side DOMAIN record — its phase, committed extent,
> preparation cursor, reservation cursor, consumption cursor, unwind
> cursor, live-record count, aggregate four-figure totals, reserved pool
> and loan-side cap headroom, and the reservation's per-source
> provenance (per era, headroom, bucket, caps) — the standalone record
> carrying the same reservation fields;
> per-batch reference counts; per-batch cooldown windows; the priority
> used-pair marks and per-batch waiting queues with their head cursors;
> the per-domain deadline; the per-day late chain (head, tail and a
> late-next link per node); the `Resolving` custody row; `stagedFresh`
> and `stagedRecycled` on `TransportBatch` (a mapping-value struct, so
> appended). Nothing is
> inserted, removed or retyped, per the in-place refresh rule.
>
> *What A2 does not do.* It does not reorder or displace allocations
> (3c), close out a batch (B), or change the wire (3d). It does not decide
> the sanctions exception (B); the owner has since resolved it
> (2026-10-02): a confirmed flag forfeits, and no exception is taken.
> It does not resolve first-caller-wins for
> an unprepared obligation, and it resolves the cross-chunk case only by
> keeping multi-chunk decisions staged and challengeable, not by
> reallocating them. It does not touch the split's reservation, the
> cursor's advance-only rule, the compatibility entry for the
> four-argument vault credit, or the per-transaction write budget — A1's
> arrested clusters stand; the roots A2 takes on are the preview and, by
> deletion or by the passed-set fix, the pre-list path.
>
> *Proofs and tests A2 carries.* Conservation with both staged terms
> after every stage, resolve page and unwind page, and the packet and
> `Resolving` row identities at every page of a many-page resolution; a
> component read is net of consumed and staged, so two stagers cannot
> together exceed a cap, while the aggregate read is the post-debit
> balance, so staging five of ten leaves five available; an untyped
> batch refuses staging and accepts a one-call draw, and its attestation
> asserts no staged component; a claimant flagged between pages is
> forfeited once confirmed and the record completes (until then the
> last page waits, retiring nothing); the deadline
> grows with the day's list and never by the stager's action; a stale
> queue prefix longer than one budget is cleared across calls; the
> mutating seam reverts for any caller but the Diamond; a multi-chunk
> claim's preparation cursor advances while its settlement cursor
> stands, an entry accrued after commitment queues for the next domain,
> and no record in the extent begins its batch pages until every day's
> transport is staged and every day's residual is reserved; two days of
> one domain cannot count the same live balance, because the reserving
> phase debits each, nor the same pool or loan-side cap headroom; a
> batch materialized after a domain's cutoff is not discovered by it and
> is drawn by the next obligation; an entry swept or expired after
> preparation makes its record stale, unwound at once and never paid on
> its staged split; a domain or record in resolution is not unwound by
> any deadline and completes; teardown reverses each source's exact
> debit, era by era, and none is over-credited; a standalone record's
> first page reserves the residual legs from the live sources and a day
> they cannot bear does not begin, and once 3c lands a contested one
> waits out the challenge state first; a cancelled wide domain tears down across calls and clears
> its extent exactly when its last record is gone, and no new domain
> commits before then; a late epoch
> inserted ahead of a continuation point is found by the resume; a
> one-page day inside a many-chunk domain does not expire before the
> domain; an unwind restores exactly what was staged and nothing a
> cursor passed; a referenced batch is refused by park, retirement and
> every day's prune; a record with a mismatched commitment is refused; a
> retry resumes from the continuation point without rescanning the
> staged prefix and stays within the bound; a record of more batches than
> one scan cap resolves and unwinds across calls with the payout only on
> the last page; a contested batch yields only its unreferenced remainder
> and the day does not resolve until covered; the deadline is
> permissionless, the cooldown is batch-keyed, priority mode is used at
> most once per obligation and batch and served oldest first, so the
> two-obligation alternation cannot starve a batch; a multi-chunk claim
> stages every chunk and pays nothing until the last is priced; the
> legacy path stages a listed pre-`D*` day and the slice consumes it
> before schedule funding, paying exactly once when its consumption
> cursor reaches its extent, so a retry before that re-prices nothing
> paid; the preview equals the settlement including
> the staged terms — by construction for the CALL sites, and the static
> read never exceeds staged coverage plus the one cursor batch; the split's restated tie
> attains the cut bound on the round-17 shape.

### The order, and why

(Closure 2's second PR landed as two — the ingress half first, the
reconciliation epoch second; see the LANDED note under slice 4 PR B.)

**#2151 (closure 2, first PR) → slice 4 PR A → slice 4 PR B → closure 2's
cutover apparatus (#2198, #2206) → transport epochs 3a → 3b → 3c → 3d →
slice 4 PR C.** (3d carries the intended era PR C's ingress validation
reads, so it precedes PR C's unfreeze; review r3. The
transport-epoch family was cut out of the cutover by #2206's landed note
(4) and is planned as its own note above, 2026-09-15.)

PR A is inert by construction (no funding writer, no custody switch), so it
carries no interval risk. PR B is the single cutover: it moves every reward
read and debit onto the holder for the active roles in one deploy, ships the
funding writer with the same activation, migrates the recovery and recycled
custody first, and freezes role changes until the carry-forward exists. PR C
depends on two things defined ahead of it — the restitution position that
receives a carried deficit (the cutover PR's), and the transport epochs that
both the receive ingresses' intended-era validation and rows 1, 5 and 13
order ahead of era balances (the 3a–3c family's) — so it cannot be specified
honestly ahead of them. The owner's
ratified sequence ("closures 3 and 2 → slice 4") is preserved: closure 2's
ENFORCING half is #2151, its MIGRATION half is the cutover PR, and slice 4's
parts land around the second exactly where their dependencies fall.

### What stays out of every slice-4 PR

The #1219 dark build and #2047 (ratified 2026-09-07, sequenced after slice 4);
the M7 ceremonies (last); and any per-call-site "remember to check" discipline
on the shared balance — the holder is the mechanism, and a single outbound
primitive asserting `balance − outflow ≥ reserve` may be added on top of it as
defence in depth, never instead of it (§5b, "the outbound-primitive chokepoint
… is WITHDRAWN as an alternative").

## 6. Recommendation (superseded by §5b — retained for its reasoning)

**No recommendation is offered.** An earlier revision of this note recommended
Option A as a strict-improvement first step; review established that it does not
establish the invariant at all, because the quantity it bounds against is
schedule accounting rather than money set aside. Withdrawing that rather than
softening it, because a fund-safety note whose recommended step leaves the
fund-safety property unmet is worse than one that recommends nothing.

What the options need before a choice is possible:

1. **Option B costed properly** — its true scope is canonical writers for every
   OUTFLOW — not only the five existing counter assignments, but
   `remitRewardBudget` and the compensation dispatches, which move earmarked
   tokens off Base with no claimant involved and would otherwise leave the
   earmark reusable after its tokens have gone — a `received` side tied to VPFI the programme actually holds rather
   than to an allocation entry, and a migration answer for a deployment that has
   already paid rewards under the old rule.
2. **Option C's boundary re-drawn to all FOUR user-owned classes** —
   `custodialCollateral`, `fallbackSnapshot` custody, `vpfiHeld`, and the settled
   `rebateAmount` — plus an aggregation mechanism for grandfathered balances that
   loan-keyed mappings cannot enumerate, plus an explicit decision that
   operational over-draw is acceptable.
3. **Option E costed** — it needs a CLAIM-CALLABLE mint primitive (the admin one
   re-enters the shared reentrancy guard, so a pull through it reverts) and
   reserved supply-cap headroom for unclaimed entitlements (the emission schedule
   is not the token's only ceiling), plus an answer for the recycled half, which
   it does not address.
4. **Option D evaluated at all** — a segregated reward set-aside removes the
   ownership question instead of accounting for it, and no revision of this note
   before r3 considered it.
5. **Whichever is chosen, three closures are required, not one:**
   the canonical bound; the **legacy settlement paths** — not only a claimant's
   pre-`D*` payout, which spends without recording and lets one claimant reuse
   the delivered allowance, but the pre-cutover branches of the expiry sweep and
   the forfeit chunk, which move legacy value into the recycle bucket without
   charging the delivered ledger either, so a keeper can drain the allowance's
   backing with no claimant involved; and the
   **detached "neither" role**, which is bounded and recorded by nothing.
   Closing only the canonical side leaves two live custody-drain paths and does
   not unblock arming.
6. **Either way, the expiry predicates change WITH the claim gate** — including
   `_entryExecutableNow`, which does not go through `backingPosition`.

What should NOT happen is a sixth subtraction. That is the one path with
evidence against it in this repository's own history — and the near-miss above
is a reminder that "cheap and strictly better" is exactly how that path gets
taken.
