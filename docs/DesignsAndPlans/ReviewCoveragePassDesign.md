# Review coverage: every line of contract code through a converged review

Status: process design, 2026-11-22. Owner's request of the same day. The
owner approved the coverage rule, the pass area by area, the order, the
coverage record and the trial on 2026-11-22, and decided the same day that
the review-only pull requests run in a private review repository and that
every finding is fixed or explicitly closed before mainnet (section 8).
He also confirmed the refactor's structure (a new structure built fresh,
the rules carried across), decided that today's facets are reviewed as
well as the new ones (stage 3 of section 6), and approved a canonical specification that the reader checks the code
against (section 3.5) and a cross review that cuts the same code a second
way (section 3.6). On 2026-12-23 he decided that each unit gets two security
reads of our own, beside the outside reviewer (section 2).
Companion: [`RefactorRulesDesign.md`](RefactorRulesDesign.md).

## 1. The problem

The owner wants every line of the contract code to have passed a converged
Codex review, including code that reached `main` before the review loop
existed and code that arrived inside large pull requests.

Measured on `main` at `b3f6537785`, `contracts/src` (368 files, 181,876
lines):

- 11% of lines are unchanged since before the first Codex review
  (2026-05-17).
- 31% are unchanged since before the loop rule (2026-07-05).
- 50 changes added more than 1,000 contract lines each. Together they hold
  60% of all lines added.
- The first batch added about 18,000 lines over nine review rounds, and no
  round came back clean.
- 39 files are longer than 1,000 lines and hold 80,156 lines. The three
  largest are 13,229, 8,863 and 5,051 lines.

A review of a very large change does not converge, and a line nobody has
reviewed since it was written is not covered by any later loop. Neither is
visible today: nothing records which code has been through a converged
review.

## 2. The coverage rule

**A piece of code is covered when its present text passed two security reads
and the outside reviewer, inside a review no larger than the size limit
(1,000 lines, section 2.3), holds every approved statement of the
specification that governs it (section 3.5), and has had its cross review
(section 3.6):**

1. **The first security read:** an adversarial read by a thread that did not
   write the code, against the five lenses of the review policy (fund
   movement and accounting, access and authority, re-entry and outside calls,
   upgrade and storage safety, off-chain trust and secrets), written up with
   what was checked and found sound as well as what was found wrong. It also
   carries a sixth lens, the specification: whether the code holds each
   approved statement that governs it (section 3.5).
2. **The second security read:** a second full read, by another thread that
   did not write the code either. It is handed in before that thread sees
   what the first read or the outside reviewer found, so it doesn't start
   from their conclusions. The two take different routes: one starts from
   the attacker, the other goes function by function, in the file's own
   order. Where the outside reviewer's own security pass finishes on the
   unit, that pass counts as this read.
3. **The outside reviewer's normal pass, converged,** with the cross-cutting
   rules of section 3.4 put in front of it.

(**Default** all three.)

The first form of this rule had one read of our own and counted on the
outside reviewer's security pass for the second. The outside reviewer's
security pass is not always available, so a rule that needs it could leave
code uncovered for a reason that has nothing to do with the code. Two reads
of our own never depend on it, and it still counts whenever it finishes.

Three rather than one because each catches what another does not
(section 7). The reviewer's clean round means something for P1 and P2, and
it filters out the lower-severity design points a reader reports. One reader
has one blind spot, and a second who starts elsewhere doesn't share it. A
rule the code simply leaves out is what all of them miss most easily, so the
checklist and the gate check of section 3.4 stand behind the three.

- **Converged** keeps its meaning from the review policy: a round on the
  final text with no P1 and no P2 finding.
- **A wave or batch pull request still runs its loop, and does not count.**
  Its code is covered later, by this pass.
- **A later change counts** when its own pull request meets the rule. A
  change in a larger pull request, or one merged without a converged
  round and both security reads, leaves the code it touched uncovered until
  the pass reaches it.

### 2.1 What "a piece of code" is

Coverage is recorded per **declaration**: a function, a modifier, a state
variable, a struct, an enum, an event, an error, a `using` directive, and
each contract's own header. The compiler's syntax tree gives the list, so
nothing is found by reading text.

Each declaration is identified by a hash of **what it means, not only of
what it says**:

- its own code, with comments and spacing removed; and
- the hash of every declaration that one of its **unqualified names**
  resolves to: a modifier, an internal function, a state variable, a
  constant, a type, a `using` binding, `super`. The compiler's syntax tree
  gives each resolution.

The hash is taken as the compiler resolves the declaration **in each
deployed contract that carries it**. An inherited function that reaches a
virtual one therefore has one hash per contract whose override differs,
and each needs its own coverage. Where every resolution is the same, the
hashes are equal and the code is covered once.

A name written with its library or contract in front (`LibX.f`) is not
folded in. It means the same wherever the text sits, the name is already
part of the code, and the declaration it names has a hash and a review of
its own.

That reason fails for code the pass leaves out (section 6): an interface,
code copied from upstream, and the libraries under `lib/`. Nobody reviews it
again when it changes, so its own hash is folded in wherever it is used,
with its library or contract in front or not. A left-out contract or
interface named as a type or a base counts with everything it declares. An
edit there, or a new version of a library, therefore asks for a new review
of the code that uses it.

Five details the rule leaves open are settled as the tool applies them:

- **`super.f` and `this.f`** are folded in, as the function they reach in
  the carrying contract, because neither word says which contract that is.
  `this.f` is an external call, so what answers it may be the getter of a
  public variable that overrides the function: the variable is folded in.
- **A bound function** (`x.f()` through a `using` binding) folds in the
  function it resolves to, and so does an operator a binding defines.
- **A contract, interface or library used as a type, a base or in `new`**
  folds in its header (name, kind and bases), never its body, which is
  reviewed as declarations of its own (left-out code aside, as above). A base given constructor arguments
  also folds in that constructor.
- **A library an import renamed** (`T.f`) folds in the library's header,
  because the text no longer says which library it is.
- **Declarations that reach each other in a circle** are hashed as one
  group: each member's hash covers the group's code and its own.

So the same text in two contracts is one covered item only when the
modifiers, types, constants and inherited functions behind it are the same
too. An upgrade-authorisation function written identically in two
contracts, each with its own owner check, is two items.

The record is a **ledger** of hashes, each with five marks: the first
security read, the second security read, the outside reviewer's converged
normal pass, the specification mark of section 3.5 and the cross review of
section 3.6. Each mark names the contract the declaration was reviewed in, and the report lists every other
place the same hash appears, so what is being counted once is visible.

**The two reads are two threads.** The second read's entry names the thread
that made it, or says it was the outside reviewer's security pass. It is
refused when that thread made the first read of any of the same code, or
wrote the fix under review. The second read also carries the date and time
it was handed in, as its own, because that date is what a planted-fault run
is measured against (section 2.3).

Coverage of the tree is the share of declaration code whose hash carries
all five marks. The report shows each mark's share beside it, so code that
has had one and not another is visible as that.

Three things follow, and they are the reason for this choice over counting
lines by their last commit:

1. **Moved code stays covered**, as long as what its names resolve to
   moved with it unchanged. A function moved to another facet in a split,
   or carried into a new directory by the refactor, has the same hash. A
   count by last commit would call every moved line new.
2. **Changed code loses coverage by itself.** Any edit changes the hash,
   and an edit to a modifier or an inherited helper changes the hash of
   everything in that contract family that names it. No one has to
   remember to mark it.
3. **A comment-only change keeps coverage.**

### 2.2 What the ledger does not say

It says every piece of code was reviewed. It does not say every
**combination** was: a function unchanged since its review may now be called
from a new place. Three things cover that, and none of them is this ledger:
the review of the new caller (which reads what it calls), the refactor's
comparison run against the tagged code, and the outside audit. The coverage
report states this limit on its first line.

### 2.3 The size limit is measured, not chosen

The limit is **1,000 lines**, the size the owner approved. It was
provisionally about 1,500 while the second layer was the outside reviewer
alone. That layer has changed, so its measurements don't carry over and the
ladder starts again. It moves only on evidence:

- **What a run measures** is the two security reads. A planted fault is
  **missed** when neither of them reported it. The outside reviewer's normal
  pass is run on the same unit and its result is recorded beside theirs.
- **Up one rung** (1,000, then 1,500, then 2,000) on **two** planted-fault
  runs at the next size, each caught in full and each with a fault of the
  missing-rule kind, which between them cover all five lenses and all
  three depths of section 7.1.
- **Provisional** between the first such run and the second. Reviews may
  proceed at a provisional limit, the report says so beside the figure,
  and a miss in the second run is a miss like any other: one rung down,
  and the units read at the provisional size are read again.
- **Down one rung** when any planted fault at the current size is missed.
  The units whose second security read was made since the last run that was
  caught in full lose that mark and are read again at the smaller size.
  **Default** only the second read goes: the first read keeps its own
  record, and one fresh read is what makes the pair whole again.
- **A fault both readers missed is a blind spot of both.** So the rule
  written from it is run by hand over every unit read since the last full
  catch, by either reader, and the review index notes that it was done.
- **No second-read mark comes before the first full catch.** Until one run
  caught in full is recorded, nothing says what the pair of readers sees.
- The aim is **one facet per review**. A facet under the current limit is
  one unit with the library functions it reaches. A facet over it is
  sliced.

The current limit and the run that set it are stated at the top of the
coverage report.

## 3. How a review is made: a review-only pull request

Existing code has no pull request to review. The pass makes one that
changes nothing.

- **Head:** the code exactly as it is on `main` at a pinned commit, plus any
  fixes already made for this unit (section 5).
- **Base:** the same tree with the unit's declarations removed.
- The pull request therefore shows the unit as new code, the reviewer reads
  it against the whole real tree, and no line differs from `main`. It is
  never merged, and it is closed when its unit converges.

The base does not need to compile. Nothing is built from it.

### 3.1 Where: a private review repository

Review-only pull requests are opened in a **private** repository that holds
a copy of the code, with the same reviewer enabled (owner decision
2026-11-22). A review comment on this repository is public, and the pass
will find faults in code that is not yet fixed. This repository shows that
an area is waiting, in review or converged, and never what was found.

- **The review repository receives the code by a one-way copy** of pinned
  commits of `main`. Nothing is ever merged there, and nothing flows back
  from it except through the fix route of section 5.
- **Nothing runs there.** The copy leaves out the workflow files and the
  dependency-update configuration, and nothing else. So no build, no
  deployment and no scheduled job can start, and the tool checks that the
  copy differs from the pinned commit by exactly those paths.
- **Two branches per unit:** `claude/review-<unit>-base` (the base) and
  `claude/review-<unit>-head` (the head), the names the trial used. Both
  are made by the tool, and the tool deletes them when it closes the pull
  request. The pull request keeps its diff and its threads after that.
- **A review-only pull request is recognised by its base**, a branch whose
  name starts with `claude/review-`. Nothing depends on a label or a title
  that someone could forget.
- **It is never merged**, and the tool refuses to open one whose base is
  the copy's `main`.

The first trial units were reviewed on this repository before that
decision. They are closed here, and the trial continues in the review
repository.

### 3.2 The unit

One review holds at most the current limit of section 2.3.

**The limit counts the file's lines as they stand,** comments, imports and
blank lines included, because a reader reads those too. Every line of a file
belongs to exactly one of its declarations, so the parts of a file add up to
the file: the opening lines (licence, imports) count once, with the first
declaration, and never again in a later slice.

**One file stays one unit where it fits.** A file longer than the limit is
cut between whole declarations. A unit of several files that is over the
limit is cut between files first, and inside a file only when that file is
longer than the limit by itself.

| Kind | The unit |
| --- | --- |
| A facet | The facet, plus the library functions it reaches that are not yet in the ledger and do not belong to a shared library with reviews of its own |
| A shared library | Its declarations in slices, each of whole declarations, in the file's own order |
| A standalone contract | The contract, sliced the same way when it is longer |

**The unit is derived, never listed by hand.** A tool reads the compiler's
syntax tree and call graph, finds the declarations a facet reaches, drops
those already covered, checks the size, splits when it is over, builds the
base and the head, and writes the pull request's description: every
declaration in the unit with its file and lines, what each calls outside the
unit, what calls it, and the cross-cutting rules checklist of section 3.4
with the unit's entry points listed against it.

A file that fits no unit by itself (the three largest libraries) is
sliced by whole declarations. Its storage structs then form their own unit,
read first, because every later slice depends on them.

**A declaration larger than the limit is reviewed in parts.** One exists
today: the main storage struct is several thousand lines by itself. Such a
declaration is cut at its members (a struct at its fields, in order, each
part inside the limit), and the ledger holds it as its parts:

- Each part has its own hash and its own marks, and names the hash of the
  whole declaration it was cut from.
- The declaration is covered when every one of its parts carries every
  mark **and** all were cut from the declaration's present text. An edit
  to one field changes the whole declaration's hash, and with it every
  part's standing, because a storage layout is read as one thing.
- Its cross review is the closing read of the whole (section 3.6), by one
  reader, which looks for what the parts cannot show each other. Its mark is
  recorded on the whole struct, never on a part, and the reader is none of
  the threads that made a security read of a part.

Each part takes as many fields as the limit in force allows, and its entry
records which fields it held. A mark therefore stands for those fields, not
for a part number: it stays when the size limit moves and the struct is cut
elsewhere, and it goes when the struct is edited. The report counts the
parts at the limit in force.

Only a declaration with members can be cut this way. A function longer
than the limit is not cut: it is a finding, and it is split in the code.

### 3.3 The loop on one unit

1. The two security reads come first, by two threads that did not write the
   unit, each handed in before its reader sees the other's. A P1 or P2
   either finds is fixed on the
   unit's fix branch before the pull request is opened. Both write-ups are
   posted on the pull request in the review repository, each finding as a
   thread and the list of what was checked and found sound as one comment.
2. The outside reviewer runs, asked for `full security-critical` and to check each
   entry point of the unit against the checklist in the description.
3. Every finding gets one of the three answers the policy allows: accepted
   and fixed, refuted with the code quoted, or deferred to a card that
   carries the label `review-finding` (section 8).
4. Fixes are made on the unit's fix branch (section 5). The review-only pull
   request is cut again with the fixes in its head, and the reviewer runs
   again.
5. The unit converges on **one** round with no P1 and no P2, on a head
   that holds every accepted fix, **and with every earlier thread on the
   pull request answered.** A thread is answered when it carries a closing
   line of section 8, or, for a P3 only, the line `Deferred to #N` naming
   an open card that carries `review-finding`. The trial showed the
   reviewer does not repeat a finding it has already posted, so a quiet
   round over an unanswered thread is not a clean round, and a second run
   on an unchanged head is not a second read.
6. The round cap and the root-fix rule of the review policy apply
   unchanged: the same seam three rounds running means one fix at the root,
   and round 15 is the stop.

A deferred finding does not block convergence only when it is P3. A P1 or P2
is fixed, or refuted with evidence. Convergence and the launch are two
different gates: a deferred P3 lets its unit converge, and its card still
refuses a mainnet until it is closed (section 8).

### 3.4 The cross-cutting rules, and the gate check

Some rules belong to no one facet: every entry point of a certain kind must
carry a certain check. The trial's known-answer unit was a real gap of that
kind, and the reviewer missed it on a plain run, because nothing in the
unit contradicted itself. It reported the gap once the rules were listed in
the description. A reviewer, and a reader, catch what a unit says wrongly
far more readily than what it leaves out.

So the rules are written down once, and used twice.

**The rules file.** One file lists each cross-cutting rule: its statement
in plain words, the kind of entry point it applies to, the check that
satisfies it, and every exemption with its reason. Examples of the kind:
which entries refuse a flagged wallet and which stay open for a close-out,
which refuse under a pause of the platform or of an asset, which refuse a
held position, which ask the Terms rule, which hold the re-entry guard,
which may be called only by the Diamond itself.

**Use 1: the checklist.** The tool writes the rules into every review-only
pull request's description, with the unit's entry points listed against
each. Both security reads work from the same list.

**Use 2: the gate check.** A mechanical check reads the compiler's syntax
tree, lists the checks each entry point carries (its modifiers and the
gate calls its body reaches before it changes state), and compares them
with the rules file. An entry a rule applies to, with neither the check nor
an exemption, is reported. It extends the check that already reads caller
gates for the ledger of open steps.

**Where they live, and when the check blocks.** What the gate check
reports on its first runs are findings, so the rules file and the check's
output stay in the review repository until it reports nothing. From then on
the rules file and the check live on this repository and the check blocks:
a new entry point is refused until it carries each check its kind requires
or is listed as exempt with a reason.

### 3.5 The specification lens

The five lenses ask whether the code is safe. None of them asks whether it
does what the platform is meant to do, and a review that reads only the
code can only confirm the code. The owner approved a canonical
specification on 2026-11-22: one file for each domain, written from his
decisions and the approved designs and never from the code, each rule a
numbered statement with a permanent id. Its form, its folder and the tests
generated from it are a design of their own, which follows this one. This
section says only what the review does with it.

**The statements are in front of every reader.** The description of a
review-only pull request carries, beside the rules checklist, every
approved statement that governs the unit, by id and text, and the rows of
the lifecycle model the unit's entry points take part in. The reader works
through them. The reviewer is asked to check each entry point against them
as it is against the checklist.

**The reader fills a trace table,** one row for each statement:

| Column | Holds |
| --- | --- |
| Statement | Its id |
| Where the code holds it | The declaration, and the line of the check or the movement |
| Refusal | For a refusal statement, the error the code raises |
| Tests | The tests that name the statement |
| Verdict | **Holds**, **differs**, or **not found** |
| Review | The review number |

**The table is read in both directions.** From the specification to the
code: every statement that governs the unit gets a row and a verdict. From
the code to the specification: every behaviour of the unit that an outside
caller can reach is matched to a statement, and one that matches none is
listed as **the specification is silent**.

**What each verdict becomes.**

- **Holds** needs nothing more.
- **Differs** and **not found** are findings like any other (section 8),
  and the code is the candidate fault. The finding closes when the code is
  fixed, or when the owner decides the statement was wrong and it is
  changed with his decision recorded. The reader never settles one by
  editing the statement.
- **The specification is silent** goes to the owner as a question with a
  recommendation. His answer becomes a statement, or the behaviour is
  removed. A behaviour never enters the specification because the code was
  found doing it.

**The specification mark.** The ledger gains a mark beside the two
reads' and the reviewer's: the specification mark, written when every statement
that governs the declaration has a verdict of holds, and nothing the
declaration does is still on the silent list. So the
security reads, the reviewer and the specification check can be reported one by one, and a
unit read before its statements were approved shows exactly what it still
owes.

**The mark is bound to the statements it was given for.** A declaration's
code hash does not change when a statement does, so the mark records what
it was judged against: the id and the hash of the approved text of every
statement that governs the declaration, and the hash of the list of
statements in each section it drew from. The mark is void when any of
those changes: a statement reworded by a new approval, or a statement
added to, dropped from or moved out of the section. The reader then traces
the changed statements again, and only those. So a rule the owner changes
uncovers the code it governs, exactly as an edit to the code does, and the
report cannot read complete against a rule nobody has checked.

**Order.** A domain's statements are approved one step ahead of the review
of its code, so a unit of stages 1 to 3 is opened with its statements in
the description. The units of the trial were read before any statement
existed. They keep the marks they earned, and the reader returns to each with the
trace table when its domain is approved. The reviewer runs again only if a
verdict changes the code, which changes the hash and reopens the unit as
any change does.

**Where the table lives.** In the review repository, with the findings. A
verdict of differs on code that moves funds is a finding, and is no more
public than any other. This repository shows the counts for each domain:
statements, held, differing, not found, and behaviours with no statement.

**The gate check's rules come from the same place.** A platform-level
statement (every entry point of a kind screens its caller, say) is a row of
the rules file of section 3.4 once it is approved, so the checklist and the
specification cannot state two versions of one rule.

### 3.6 The cross review: a second cut

A unit is close to a file: one facet with the library code it reaches, or a
slice of a large library. Section 2.2 states the limit of that: every piece
of text is reviewed, and not every combination. A second pass in the same
grouping would cost as much again and look from the same angle. The owner
asked on 2026-11-22 for a review that cuts across the first, and approved
this form the same day.

**Every line is reviewed in two groupings, by different readers: once with its
file, and once with the user action that runs through it.**

| Code | First review | Cross review |
| --- | --- | --- |
| Standalone contracts, rule libraries and today's facets (stages 1, 2 and 3a) | By file or slice | By user action: each action that runs through them, followed from its entry to the last change of a balance |
| The refactor's new facets (stage 3b) | By user action, since the refactor is built one action at a time | By file: each finished facet read whole |
| A file reviewed in slices | By slice | A closing read of the whole file by one reader, for what fell between slices and for slices that disagree |

**A review by action** follows one user action through every facet and
library it touches, and reads it against that action's statements and its
step in the lifecycle model. The unit tool builds it from the call graph it
already reads, as a review-only pull request cut the other way. The size
limit applies. An action too long for one review is cut where it calls back
into the platform's own entry points.

**What form it takes.** For an action that moves funds: one security
read and the outside reviewer's converged normal pass, on the new grouping.
For a read-only view: the read alone. A second read is not asked for here:
the text has had its two, and this read is for how the pieces meet.

**The reader of a cross review is neither of the readers of the first review
of the same code.** The tool that writes the mark refuses when it is a
thread that made either security read.

**The fifth mark.** The ledger carries the cross review as its own mark,
beside the two security reads', the reviewer's and the specification's.
Covered means all five.

**A declaration on no action's path is listed.** It is dead code, or
behaviour nobody specified, and each one becomes a question.

**A third cut, by machine: by stored value.** For every stored figure that
holds funds or a position's status, a generated table lists every place
that writes it and every place that reads it. Each writer is matched to the
statement that permits it. Four checks of this kind exist today, each for
one figure (the loan's terms, its collateral, its start and term, and raw
payouts). The table makes the set complete, and a new writer with no
statement is refused. It is read from the compiler's syntax tree, costs no
reading, and runs on every change.

**Order.** Actions that move funds are cross-reviewed first.

### 3.7 Off-chain code that can move or misdirect funds

The rule of section 2 is about contract code. Other code can also move or
misdirect funds: the keeper sends transactions with a funded key, the apps
build what a user signs, the agent holds a signing path, and the deploy
and configuration scripts set every role and address. The owner asked on
2026-11-22 that it be reviewed the same way.

**In scope: any file that** holds or uses a signing key, builds a
transaction or a message that a user or a key signs, or sets a role, an
address or a setting on a chain. Today that is the keeper and the public
keeper bot, the transaction builders of both apps and of the shared
library, the agent's signing path, the sanctions services, and the deploy
and configuration scripts. The review of the deploy scripts is its first
part.

- **The scope list is generated.** A check finds every file that reaches a
  signing or transaction-building module, directly or through an import,
  and refuses one that is on no list. A hand-kept list would miss the new
  file that signs.
- **What a signing path reads is in scope with it.** A file that signs
  takes the address it sends to, the interface it encodes against and the
  network it uses from somewhere else: the deployment addresses, the
  interface bundle, the network settings, the code that loads the
  environment. A change there redirects a signed transaction without
  touching a file that signs. So the check also follows each in-scope
  file's own imports downwards, to every module and every data file it
  reads, and those join the scope. A value read from the environment or
  from a store joins as a named input of the unit, with where it is set.
- **A unit's mark covers what it read.** The hash a review mark is taken
  over includes the unit's files and every file and data file its signing
  paths read. A change to any of them makes the mark stale for every unit
  that reads it, and the ledger's check lists those units by name. The
  deployment addresses change with every deploy, so their part of the
  hash is taken over the fields a signing path reads and their shape, and
  a redeploy to new addresses shows as a listed change that the unit's
  reviewer confirms, not as a silent pass.
- **The same two reads and outside reviewer,** inside the same size limit, with the planted
  runs, the cross reader and the closing lines of section 8.
- **Six lenses of its own:** keys and secrets; what is signed and for
  whom; trust in what the code reads (the indexer, a node's answer, the
  environment); what a failure and a retry do; the most the key's role
  allows; and pinned dependencies.
- **Its own rows in the ledger.** A row is a file, and its hash is of the
  file's content with comments and spacing removed. The specification
  mark applies where a canonical statement governs the file, as the keeper
  operations and app domains become canonical.
- **A number of its own, off-chain coverage,** reported beside the
  contracts' coverage and never mixed into it.

It is gated at the audit tag, so the auditors can read what was found.

### 3.8 Proof of the core arithmetic

For the pure rule libraries (the interest ledger, the valuation rule, the
liens), a symbolic checking tool examines every possible input, not
samples, for two properties: rounding never favours the wrong party, in
the direction each fund-movement statement states, and what goes in equals
what comes out plus what is held. The proof files sit beside the
libraries, and each names the statement it proves.

**The tool is a scout point, with a default.** Three kinds were
considered: the compiler's own model checker; a symbolic runner that takes
property tests written as ordinary tests and runs them over every input;
and a separate prover with its own specification language, under a
licence. **Default** the second: the proofs are then tests of the shape
this repository already has, in the same language, tagged with statement
ids like any other test. The first is run as a second opinion where it
finishes. The third costs money and is the owner's choice.

**The limit is stated.** A multiply-then-divide at full width often does
not finish in a solver. Where it does not, the property is proved over the
library's separate steps, or at a reduced width. The record keeps three
lists and never fewer: **proved** in full, **bounded** (proved at a stated
width or over stated steps), and **not finished** (the tool gave up or ran
out of its time). A property on the third list is never read as proven.
Its fallback is a comparison against the reference model over a very large
number of random inputs, with the mutation run, and it is labelled
**sampled** wherever it is reported. A bounded property stays covered by
the unit tests at its limits and by the mutation run. A pilot on the interest ledger fixes the tool, measured by
which properties it proves inside a stated time.

The scope is the pure libraries only. Such a tool is practical on code
with no storage and no calls out, and not on a facet. The proofs run on
the tagged code and after any change to a library they cover, not on
every pull request. They are gated at a mainnet.

**Widened to the vault and its liens (owner decision, 2026-12-14).** The
owner approved machine-checked rules on the vault code and its liens, beside
the library proofs (#4542). They need the third kind of tool, the separate
prover, because the rules are about stored state, delegated calls and many
steps in a row, which the symbolic runner does not reach. That prover is now
open source, so it costs no licence, and the rules are written and run in
house. The audit firm reads the rule files as part of its first pass.

- **When:** after the vault checks the amount of every movement against the
  owner's own commitment (#3379, the last part), and before the tag. The
  vault code is small and changes little in the refactor.
- **The rules, in order:** no vault balance falls except by the vault's own
  outflow, swap, one-transaction loan or a closed allowance, with an allowed
  class and a recorded commitment; the owner's own withdrawal never takes
  more than the free balance; a commitment never pays more than it holds,
  and what is held never exceeds what the vault tracks, nor that its
  balance; a collateral lien pays the lender's side no more than its own
  cap, and each budget holds; a commitment is created, widened or extended
  only from an owner proof the vault checks itself, and afterwards only
  shrinks; every payee comes from the vault's own record or its fixed code;
  a position token moves only by the routes its holder authorized, or by a
  mint bound to a commitment; the vault code changes only through the
  delayed path; every allowance is zero at the end of its transaction, and a
  one-transaction loan ends at or above the starting balance plus its fee;
  the platform cannot write the recovery address, the allowlist or what
  makes a vault genuine; and the owner's withdrawal of a free balance is
  never blocked by the platform's state, outside the bounded exceptions of
  VLT-050.
- **The same three lists** as above: proved, bounded, not finished. A rule
  not finished is never reported as proved.
- **Later:** a rule over the whole platform (what is paid in for a loan ends
  in a holder's vault, the treasury, a budgeted payee, or is still held),
  fuzzed first and proved where the prover finishes, after the refactor
  freezes and beside the audit.

## 4. The records

| Record | Where | Holds |
| --- | --- | --- |
| The ledger | This repository, beside the contracts | Each hash with its five marks: the first and the second security read, the outside reviewer's normal pass, the specification and the cross review, each as an opaque review number. No finding, no description |
| The coverage report | Generated, printed by one command and by CI | Per area and per file: the share that carries each mark and the share that carries all five, each uncovered declaration by name, and the trace counts for each domain |
| The stored-value table | Generated, in this repository | Each stored figure that holds funds or status, every writer and reader of it, and the statement that permits each writer (section 3.6) |
| The trace tables | The review repository, one for each unit | Each statement that governs the unit, where the code holds it, its tests and its verdict (section 3.5) |
| The order list | This repository, beside the ledger | The areas, their order and their state: waiting, in review, converged |
| The findings | The review-only pull requests, in the review repository | Every finding is a review thread: its round, its severity, how it was answered and how it was closed (section 8) |
| The findings report | Generated by one command from those threads, kept in the review repository | Every finding of the pass in one table. Fixed at the audit freeze and handed to the auditors privately |
| The review index | The review repository | Each review number: its pull request, its unit, its reading threads, its mode and rounds |

**What this repository shows is areas and status, never findings.** The
ledger says code was reviewed and nothing about what was found. The report
shows what is not yet covered, which is true of a platform that has not
launched and reaches zero before it does.

The findings have one home, the threads. The findings report is read from
them and is never edited by hand, so the two cannot disagree.

**A ledger entry is checked, not trusted.** The tool that writes an entry
recomputes the hashes from the reviewed head, and a check in CI refuses an
entry whose hash matches no declaration in the tree at the commit it names.
It also refuses a mark that names a contract which does not carry the code
there, a security read or cross-review mark that names no thread, a second
read by the thread that made the first, and a part that is not a run of its
struct's fields.

**How that is checked without a build for each commit.** The hash needs the
compiler to resolve names, and nothing else. Asked for the syntax tree
alone, the compiler resolves every name and generates no code, which takes
about half a minute for the whole tree where a build takes far longer. The
check takes the sources, the libraries and the remappings of the named
commit out of git into a temporary folder, reads that tree, and compares.
Commits with the same sources share one reading, an empty ledger needs none,
and the working tree is used only when it is unchanged and has the same
sources as the commit. Nothing is cached between runs.

*Alternatives considered.* Recording the hash and checking it only when that
commit happens to be built was rejected: the check would then usually take
the ledger's word. One kept build for each pinned review commit was
rejected: it is a store that has to be trusted and kept, to save half a
minute. Checking only the entries a change adds was rejected for the same
reason, and stays open if the ledger ever names so many different source
trees that the time matters.

## 5. Where fixes go

A fix is contract code, so it follows the standing rule: it joins the batch
or the second wave, on this repository. It is never applied in the review
repository, whose copy only follows `main`.

- Each unit has a fix branch, handed to the batch assembler like any other
  ready branch, described in neutral words.
- The unit's review is cut against that branch, so convergence is judged on
  the fixed code before the fix lands.
- When the fix reaches `main`, the hashes recorded at convergence match the
  tree and the unit is covered. If the fix was changed on the way in, the
  hashes do not match and the unit shows as uncovered. That is the wanted
  result.

## 6. Order, and the fit with the refactor

The refactor design (section 3.1 there, confirmed by the owner on
2026-11-22) builds a new structure in a new directory and carries the rules
across. The ledger makes the fit simple: **carried code keeps its hash and
stays covered, and rewritten code arrives in small reviewed pull requests
that count by themselves.**

| Stage | What is reviewed | When | Counts after the refactor |
| --- | --- | --- | --- |
| 0 | The trial (section 7) | Now | It is a real unit |
| 1 | Standalone contracts: the vault and backstop implementations, the token and cross-chain contracts, the price guard, the sanctions lists, the governance contracts, the listing executor | Now, where the batch does not touch them | Yes: the refactor does not recut them |
| 2 | The rule libraries: the interest ledger, the loan clock, the numeraire rule, the vault outflow policy, the encumbrance and custody writers, the fee host's rules, the reward and recycling rules | Each after the wave that touches it has landed | Yes, declaration by declaration. A declaration the refactor edits is reviewed again in the pull request that edits it, and only that one |
| 3a | Today's facets | Each after the wave that touches it has landed, beside the refactor | Declaration by declaration, where the refactor carries the text unchanged. See below |
| 3b | The refactor's new facets | With the refactor pass, as each is written | Yes: they are the launched code |
| 4 | Read-only facets and metrics, today's and the new | Last | As stage 3 |

Inside every stage, code that moves funds goes first, and code the batch
touches waits for its wave.

**Stage 3, the facets: today's code and the new code are both reviewed.**
The first form of this design left today's facets out, because the
refactor writes a new structure and a review of code about to be rewritten
looked like a review done twice. The owner decided on 2026-11-22 that
today's code is reviewed too. The reasons are sound ones:

- **Today's facets are what runs.** They are live on the testnets until
  the switch, and they are the reference the refactor is compared against.
- **The comparison run proves the new code behaves like the old. It does
  not prove the old was right.** A fault carried faithfully passes the
  comparison. A finding in today's facet is fixed in the rule before it is
  carried, and becomes a test the new code must pass.
- **The reading is not thrown away.** A declaration carried unchanged
  keeps its hash and its marks. For one that is rewritten, the reader of
  the new facet starts from the old unit's findings and trace table.

**3a, today's facets.** Each is a unit like any other: by file, inside the
size limit, with the rules checklist and the statements in the
description, two security reads by threads that did not write it and the
outside reviewer's converged pass. Its cross review is by user
action (section 3.6). A facet the batch touches waits for its wave.

**3b, the new facets.** Each is written in pull requests that meet the
coverage rule themselves: inside the size limit, with the checklist and
the statements in the description, two security reads by threads that did
not write it, and the outside reviewer's converged pass. Every line of the new tree is covered as
it is written. Their cross review is by file.

Three things keep 3b honest:

- **A new facet's pull request counts only if it is small.** A refactor
  step that arrives as one large change is cut into units by the pass like
  any other uncovered code.
- **A finding of 3a on a rule is carried as a test.** The new facet's
  review confirms the test is present and passes, so a fixed finding
  cannot reopen in the move.
- **The gate check of section 3.4 runs on both trees**, since it is
  mechanical and costs nothing.

**Which tree the report is read on.** The audit tag and a mainnet are
gated on the tree that is launched. Today's tree has its own report, read
beside it, and its findings are closed by the same rule (section 8)
wherever they were found.

Stages 0 to 2 hold about half the lines and most of the rules that move
funds, and run beside the batch. Stage 3a adds the other half once, at
about the cost of the first half.

**What is not in the pass**, each listed in the order list with its reason:

- `vendor/`: code taken from upstream at a pinned commit. It is checked by
  comparing it with upstream, not by review.
- The storage-layout probes: never deployed.
- Interfaces: an interface's declarations are covered with the code that
  implements them.
- Deploy and configure scripts under `contracts/script`: outside
  `contracts/src`. The deploy rehearsal is their check. A review pass over
  the deploy and configure scripts is a separate card, recommended after
  this one.

## 7. The trial

One real unit first: `ProfileFacet` (847 lines), run by the security
thread. It answers what cannot be known from here:

1. Does the reviewer run on a pull request whose base is not `main`, and on
   which trigger?
2. Does it read the whole unit, or stop part-way? Checked with a
   **known-answer unit**: one past fault, already fixed, is reviewed as its
   text stood before the fix. The pass must report it.
3. How noisy is a second run on an unchanged head? This sets the number of
   clean rounds section 3.3 asks for.
4. Is 1,000 lines the right size? Answered by the ladder of section 2.3.
   The trial also runs one slice of a large library.
5. Does any workflow, site preview or Worker build run in the review
   repository, on a pull request, a push or a schedule? None should.
6. How long does one unit take from opening to convergence? This sizes the
   pass.

7. Does the reviewer's mode change what it does on a review-only pull
   request? (First result below: it did not.)

**First result (2026-11-22).** The review-only pull request for
`ProfileFacet` came back clean after one round, in about ninety seconds for
847 lines. A plain review and a `full security-critical` review gave the
same output, and the reviewer's separate security pass did not start. The
security thread's own read of the same file had found four low-severity
points, and the reviewer added none.

**Second result (2026-11-22).** A copy of the same file with three faults
planted in it was reviewed at `full security-critical`. The reviewer
reported all three as P1, each on the right line, within about two minutes,
and followed each one's effect across facets and libraries. A whole-file
review-only pull request therefore works, and a clean round is evidence for
P1 and P2.

**Third result.** A unit of 1,442 lines with three planted faults: all three
reported as P1, on the right lines, in about three minutes. The size limit
moved to about 1,500, and returned to 1,000 when the second security read
was added (section 2.3).

**Fourth result.** A second run on the same head, with the first run's
threads still open, reported nothing: the reviewer does not repeat what it
has posted. So one clean round is the rule, and it counts only with every
earlier thread closed (section 3.3).

**Fifth result.** The known-answer unit, 380 lines, as its text stood
before a real gap was fixed: a rule that every sibling entry elsewhere
carries and this one left out. A plain run came back clean and **missed
it**. With the cross-cutting rules listed in the description, the next run
reported it as P1. That is the reason for section 3.4.

**Sixth result.** No workflow ran in the review repository.

Questions 1, 2, 3, 4, 5 and 7 are answered. Question 6 (the time for a unit
with fixes) and one slice of a large library remain.

### 7.1 The planted-fault run

A clean read means only as much as the readers are known to catch. So
units with faults planted in them are reviewed, on branches made for that
and never merged:

- The base of a planted-fault pull request is named
  `claude/planted-<n>-base`, so it is never read as review-only and the
  launch check of section 8 does not count its threads. It is closed when
  read.
- **Branch clean-up is the tool's job, not a person's.** It deletes the
  branches of every pull request it closes, and its weekly report lists any
  `claude/review-` or `claude/planted-` branch that has no open pull
  request. The review repository's access is set up to allow that.
- The faults cover each of the five lenses, at more than one depth: one
  visible in a single function, one that needs two functions read
  together, one that needs a library the unit calls.
- **Every run includes a missing-rule fault:** a check removed from an
  entry point that no sibling in the unit carries, so nothing in the unit
  contradicts it. It is the kind the reviewer missed on a plain run.
- **The readers don't know.** Neither security read is made by the thread
  that planted the faults, and neither reader is told what was planted, how
  many there are, or what the other found.
- The result is a table: each planted fault, and whether the first read, the
  second read and the outside reviewer each reported it. A fault neither
  security read reported is a miss (section 2.3). The table says which
  reader missed what even when the other caught it, and it stays private.
  The public ledger holds the run's unit, its size and its counts.
- **It repeats by itself.** After every ten units (**Default**), and
  before any step up the size ladder, the tool opens a planted-fault pull
  request at the current size with faults drawn from a kept set and new
  ones added by the security thread. The ten are counted by their second
  security read. No second-read mark is written to the ledger while the
  latest run has a miss.
- A fault any of them missed is kept in the set for every later run.

The **Default** values after the trial: one clean round, 1,000 lines
a unit, a planted-fault run every ten units.

## 8. Every finding closed before mainnet

A private review must not become a place where an open finding is
forgotten. So the launch refuses until every finding has an explicit end.

**A finding** is a review thread on a review-only pull request, or a card
carrying the label `review-finding`. A finding deferred from the pass gets
its card in the review repository. A finding deferred from an ordinary
pull request on this repository, where the thread is already public, gets
its card here, and the weekly sweep labels the cards earlier deferrals
already opened.

**A finding is closed in exactly one of three ways**, written as the first
line of the thread's last reply, and the thread resolved:

| First line | Means | Who may write it |
| --- | --- | --- |
| `Closed: fixed in <commit>` | The fix is that commit | The thread that fixed it |
| `Closed: refuted` | The reply quotes the code that disproves it | The triaging thread |
| `Closed: accepted by the owner` | Left as it is, with a link to the owner's own words | Only on the owner's decision |

**A deferral is not an end.** `Deferred to #N` keeps the finding open until
card N is closed, and card N carries `review-finding`.

**A commit on this repository that fixes a finding of the pass is described
in neutral words.** The link between the two is the closing line in the
review repository, never the commit message here.

**The launch check `review findings closed`** refuses a mainnet while any
of these is true:

1. A review-only pull request is still open.
2. A thread on one is unresolved, or resolved with no closing line.
3. A closing line names a commit that is not in the code being launched.
4. A `review-finding` card is open, in either repository.
5. The coverage report is below 100% and an uncovered declaration is not
   listed with the owner's acceptance.
6. The coverage report was not made from the code being launched: it names its
   commit and a hash of what it counted, and both must be the launch's.
7. The committed findings report shows anything this run does not read.

Point 5 is what ties a fix to the launch: a fix that never reached `main`,
or changed on the way, leaves its declarations uncovered (section 5).

It reads both repositories, the review repository with a read-only token
held as a secret. **No answer is a refusal, never a pass**: a missing or
expired token stops a launch. It runs in three places: the release gate
workflow, the mainnet deploy's preflight, and the weekly sweep, which only
reports. On this repository its output is a verdict and counts (how many
open, in which area), never a finding's text. One command produces the
verdict and the findings report, so the report the auditors read is the
one the launch was judged on.

## 9. After the pass: keeping coverage

- A contract pull request that meets the rule adds its own hashes. A weekly
  sweep reads every merged contract change, records the ones that count, and
  lists the declarations the others left uncovered. Those join the order
  list.
- The coverage report runs in CI as a warning now.
- **At the freeze before the audit it blocks:** the tag is cut only when the
  report reads 100%, or every uncovered declaration is listed with its
  reason and the owner's acceptance.
- The auditors are given the ledger and the report.

### 9.1 The second round: the frozen code read again

The owner decided on 2026-12-22 that the whole launched tree is read once
more after the refactor, before the code goes to the auditors (#5016).

**The ledger cannot show this.** It is keyed by hash, so code the refactor
carries unchanged keeps its marks. That is right for coverage, and it means
a full coverage report says nothing about a second read. The second round
therefore has a record of its own, `contracts/review-coverage/second-round.json`,
in which each run names the commit it read. Coverage stays the measure of the
first round, and both must be full before the audit tag.

- **The freeze.** When the refactor pass ends, its last commit is recorded as
  the frozen commit. It must come after the pre-refactor tag. Runs read that
  commit, or a later one that carries a fix.
- **A run** is one complete read of one unit that found no P1 and no P2. A run
  that stopped part-way or found something is not recorded here: its findings
  go to the review repository like any other, and the unit is run again.
- **A fix makes the whole unit run again.** A run holds only while every
  declaration it read is unchanged, so one edited line voids the run and not
  only the edited function's share of it.
- **Fresh.** A run is refused if its thread read or fixed any code in the first
  round, or if it reuses a first-round review number. It is any code, not that
  code: the refactor edits, moves and renames, so no record can say which of
  today's code a thread has met before. Who took part is read from every
  committed version of the ledger, since a planted-fault miss or a newer read
  takes marks out of the present one. The reader is
  given the unit, the rules and the approved statements, and none of the first
  round's findings. That last point is a working rule: no check can prove it.
- **The size and the measured proof** are the first round's: the limit in force
  when the run was made, with a struct over it cut at its fields as section 3.2
  states and nothing else cut, proved by two planted-fault runs that each carried a
  missing-rule fault. A miss in the next planted-fault run voids the runs since
  the one before it.
- **What voids a run** is a change of what the code means, by the hash of
  section 2.1, or an edit to the text of a function, modifier or constant the
  unit names with its library in front (`LibX.f`). The ledger leaves the second
  out on purpose (section 2.1); here it counts, so every place where edited code
  meets the code that calls it is read again. It goes one step, not further: a
  function whose own text did not change is read again as part of its own unit,
  and that read answers for its callers. A type named that way is left out: a
  change its users can notice either stops them compiling or is a change of
  stored layout, which the storage-layout guard refuses. Each text counts under
  the name that calls it, so two library functions that swap bodies void it too.
  Where an inherited declaration means different things in different contracts,
  which contract has which meaning counts as well, so two contracts that
  exchange meanings void it.
- **An exception** is the owner's alone, recorded by declaration with the
  reason and the owner's own words.

`contracts/script/second-round.mjs` decides it, in three places: the tool that
writes a tag's record refuses to make an audit or mainnet tag, the release gate
asks again when the tag is pushed, and the mainnet deploy asks before it sends
anything. Its output is counts and the names still to read, never a finding.
It is row A10 of the register.

**Root check.**

1. *The root.* No check knew at which commit a piece of code was read. The one
   rule is the verdict in `second-round.mjs`, over one record bound to commits.
2. *Can it take the fix?* Yes. Every caller asks that verdict and none has a
   copy of it.
3. *Downstream, found by searching the tree for the script's name and for every
   user of the functions it changed:*
   - `baseline-record.mjs` (writes a tag's record): changed, it asks the verdict
     and writes nothing on a refusal.
   - `mainnet-gate.yml`, the release gate: changed, one step asks it with the
     ref. The job already has the full history, the libraries and the compiler.
   - `deploy-mainnet.sh`: changed, it asks before the first broadcast.
   - `predeploy-check.sh`: changed, it asks only whether the record is well
     formed. With no run recorded that reads no commit, so a shallow clone
     passes. Once runs are recorded, it reads the full history, and a shallow
     clone fetches the rest itself (`fullHistory`), as it already does for a
     commit it lacks. So its callers with a shallow checkout, the contracts
     checks in `ci.yml` and the regression shards in `mainnet-gate.yml`, need
     no change. A history that can't be fetched is refused.
   - `review-coverage.mjs`, the first round: works unchanged. It shares the
     reader of several commits (`treesAt`), which was its own code before. The
     ledger's hash is unchanged; the text of what is called by a full name is a
     separate answer that only the second round reads. Its names now show an
     array's length, so a review record written under an old name of such a
     function is refused by name, and derived again.
   - `review-findings-check.mjs`, the launch verdict: works unchanged. It reads
     the coverage report, whose fields are the same.
   - The apps, the keeper and the indexer read none of these.
4. *Path fixes:* none.

**Alternatives considered.** Clearing the ledger at the freeze was rejected: it
would destroy the first round's proof, which the audit pack states. A second
set of marks inside the ledger was rejected: a hash carries no commit of its
own, so moved or duplicated text would look read. A signed statement that the
round was done was rejected: it is not a proof the check can read.

## 10. Tests (acceptance)

1. A function moved to another file keeps its coverage. The same function
   with one changed operator loses it. A comment-only change keeps it. Two
   functions of identical text behind modifiers of different bodies have
   different hashes, and so does one inherited function in two contracts
   that override a virtual function it calls differently. An edit to a
   modifier uncovers every function that names it and no function that
   does not.
2. The unit tool, given a facet, lists exactly the declarations the
   compiler's call graph reaches, drops covered ones, and splits a unit over
   the limit into slices of whole declarations.
3. A review-only pull request's head differs from the pinned commit only by
   the unit's fix branch, and its base differs from its head only by the
   unit's declarations. The tool refuses to open one otherwise.
4. A ledger entry whose hash matches no declaration at its commit is
   refused in CI.
5. The sweep records a contract change of 400 lines with a converged
   round and two security reads, and lists the declarations of a change of 3,000
   lines as uncovered.
6. The report's total equals covered declaration code over all declaration
   code, and every exclusion appears with its reason.
7. The trial's known-answer unit is reported by the pass, and the
   planted-fault table states, per fault, which of the three reported it.
8. The launch check refuses with one open review-only pull request; with
   one unresolved thread; with a resolved thread that has no closing line;
   with a closing line whose commit is not an ancestor of the launched
   commit; with one open `review-finding` card; and with no answer from the
   repository. It passes when none of those holds and the report reads 100%.
9. A pull request against `main` is never read as review-only, and the tool
   refuses to open a review-only pull request whose base is `main`.
10. The findings report lists exactly the threads of the review-only pull
    requests, and a thread added after the report was generated makes the
    committed report stale and the check say so.
11. A hash that lacks any one of the first read, the second read and the
    reviewer's mark is reported as not covered. The ledger's entry check
    refuses a security read whose thread wrote the fix under review, and a
    second read by the thread that made the first, over any of the same
    struct fields included. A second read that names the outside reviewer
    in place of a thread is accepted. One that names both, or neither, is
    refused, and so is one that carries no date of its own. A cross review
    by the thread that wrote the fix under review is refused.
12. A planted-fault pull request is not counted by the launch check and
    its branches cannot be opened against `main`.
13. The ledger's entry check refuses a second-read mark until one
    planted-fault run caught in full is recorded. With a miss in the latest
    run it refuses every one made since the last full catch, the limit steps down one rung, and the
    units read a second time since the last full catch are listed as
    needing that read again. A step up is refused without a full catch at the next size.
14. The tool deletes the branches of a review-only pull request it closes,
    leaves those of an open one, and reports a `claude/review-` branch with
    no open pull request.
15. On this repository the launch check prints a verdict and counts, and
    no text from a review thread. With no token for the review repository
    it refuses.
16. The one-way copy differs from the pinned commit by exactly the
    workflow files and the dependency-update configuration, and nothing
    runs in the review repository.
17. A round with no new finding does not converge a unit while an earlier
    thread on its pull request has no closing line.
18. The gate check, on a tree where one entry point lacks a check its kind
    requires, reports that entry and that rule. It passes when the entry is
    given the check, or an exemption with a reason, and refuses an
    exemption with no reason.
19. Every review-only pull request's description carries the checklist
    generated from the rules file, with the unit's entry points listed
    against each rule. A description that differs from what the file
    generates is refused.
20. A planted-fault run with no missing-rule fault does not count toward a
    step up the size ladder.
21. A declaration with both security reads and the reviewer's mark and no
    specification mark is reported as not covered, and names the statements
    it still owes a verdict on.
22. A trace table with a blank verdict, or a row whose statement id is not
    in the approved specification, is refused.
23. A specification mark is not written while a row of the unit's table
    reads differs or not found, or while the unit has an entry on the
    silent list.
24. A review-only pull request's description lists the approved statements
    that govern its unit, generated from the specification. A description
    that differs from what the specification generates is refused.
25. A planted fault that breaks a stated rule and no safety lens (a fee
    taken at a rate other than the stated one) is reported by the trace
    table as differs.
26. A declaration with every mark but the cross review is reported as not
    covered.
27. A cross-review mark whose reader made either security read of the same
    declaration is refused.
28. The unit tool, given a user action, builds a review whose declarations
    are exactly those the action reaches, and cuts it at the platform's own
    entry points when it is over the size limit.
29. A declaration no action reaches appears on the list of section 3.6.
30. The stored-value table lists a writer added in a test tree, and the
    check refuses it until a statement permits it.
31. A file reviewed in slices does not carry its cross-review mark until
    its closing read is recorded.
32. A statement reworded by a new approval, with no change to the code,
    voids the specification mark of every declaration it governs and of no
    other. A statement added to a section voids the marks drawn from that
    section until each is traced against it.
33. A unit with one P3 thread that reads `Deferred to #N`, where card N is
    open and labelled, converges. The same thread with no card, or a P2
    deferred the same way, does not. The launch check still refuses while
    card N is open.
34. A declaration larger than the limit is cut into parts inside the
    limit. It is reported as not covered while any part lacks a mark, and
    again after an edit to any one of its members.
35. A new file that imports a signing module and is on no scope list is
    refused by the scope check. Off-chain coverage falls when a covered
    file changes by more than its comments, and the contracts' coverage
    is unchanged by it.
36. The lines of a file's declarations add up to the file's length, with
    comments, imports and blank lines counted once. A file at the limit is
    one slice, and a file one line longer is cut between whole
    declarations.
37. The launch check refuses a coverage report that does not say it asked
    for all five marks.
38. A proof of a rounding direction fails when the direction is reversed
    in the library. A property proved only at a reduced width is listed
    as bounded, and one the tool did not finish is listed as not finished
    and reported as sampled. Neither is ever listed as proved.

37. With every mark of the first round in place and no second-round run, the
    audit tag is refused. It passes once each declaration of the tagged code
    is in a complete clean run on its present text.
38. A fix to one function of a unit voids the unit's whole run. The other
    units' runs hold, except one that calls the edited function by its full
    name: that one is void too.
39. A second-round run is refused when it reads a commit from before the
    freeze, when its thread took part in the first round, when it is over
    the size limit in force (a struct's part counts by itself, so one field over
    the limit is refused), and when the next planted-fault run has a miss. Two
    declarations under one name in a file are refused too: one would hide the
    other.

## 11. Residuals

- **Text, not combinations** (section 2.2).
- **Two reads of our own, and one reviewer.** They do not replace the
  outside audit and are not presented as one.
- **The outside reviewer's security pass is not always available.** Coverage
  never waits for it. A unit it did not finish has two reads of ours in its
  place, and the ledger says which one stood as the second read.
- **Our two readers work from the same rules.** They take different routes
  and don't see each other's results, but they share the lenses and the
  rules file. The outside reviewer and the outside audit are the check on
  what those leave out.
- **Any of them can miss.** The planted-fault run measures them throughout
  the pass, and the report states the catch rate beside the coverage figure.
  A coverage figure is never shown without it.
- **Planted faults are ours.** The readers are measured on the kinds of
  fault we thought to plant.
- **A rule nobody wrote down is checked by no one.** The checklist and the
  gate check cover the rules in the rules file. A rule missing from the
  file is found only by a reader who knows it, or by the outside audit. The
  file is reviewed like code, and a finding of the missing-rule kind adds
  its rule to the file before it is closed.
- **Findings are private until fixed.** This repository shows that a unit
  converged, never what was found. A fix's commit is public when it lands,
  as every fix is.
- **The launch check depends on a token that reads the review repository.**
  Without it the check refuses, which is the safe direction and a step the
  owner must keep alive.
- **Two repositories can drift.** The copy is one-way and by pinned commit,
  and the tool refuses a head that differs from the pinned commit by
  anything but the unit's fix branch.
- **A closing line is written by a person or an agent.** The check verifies
  the commit and the coverage, not the judgement in a refutation. The
  auditors receive every refutation in the findings report.

## 12. Alternatives considered

1. **Count a line by its last commit.** Rejected: every facet split and the
   whole refactor would read as new, and carried code would be reviewed
   twice.
2. **Review-only pull requests on this public repository.** Considered,
   and chosen for an hour on 2026-11-22 before the owner replaced it:
   findings on unfixed code would be public. The launch check that came
   with it is kept.
3. **A pull request that edits every file trivially so the loop runs.**
   Rejected: it changes history for no change in code, and the size problem
   stays.
4. **Ask for a review of whole files outside a pull request.** Rejected:
   no rounds, no threads, no record of convergence.
5. **Leave today's facets out, since the refactor rewrites them.** This
   design's first form. Overruled by the owner on 2026-11-22: today's
   facets are what runs and what the new code is compared against, and a
   fault carried faithfully passes a comparison (section 6, stage 3a).
6. **Skip the pass and rely on the refactor.** Rejected: the rule libraries
   are carried, not rewritten, and they hold the rules that move funds.
7. **One facet with all its libraries per review.** Rejected: one facet
   reaches the 13,229-line shared library, and the size limit is the point.
8. **Make wave pull requests count.** Rejected on the measurement: nine
   rounds, none clean.
9. **A register file of findings committed to `main`.** Rejected: it would
   publish the findings, and it would be a second copy of the threads that
   could disagree with them.
10. **Recognise review-only pull requests by a label.** Rejected: a
    forgotten label hides a pull request from the launch check. The base
    branch's name cannot be forgotten.
11. **The outside reviewer alone.** Rejected on the trial: it reported every
    planted P1 and none of the reader's four design points.
12. **The security reads alone.** Rejected: two readers of ours work from one
    set of rules, and the reviewer costs minutes per unit.
13. **Choose the size by judgement.** Rejected: a planted-fault run takes
    three minutes and measures it.
14. **A second clean round for units that move funds.** Dropped on the
    trial: a second run on an unchanged head is not a second read.
15. **The checklist alone, with no gate check.** Rejected: the checklist
    relies on the reviewer reading it every time. The same rules checked
    mechanically cannot be skimmed, and the check stays after the pass.
16. **The gate check alone, with no checklist.** Rejected: the check sees
    that a gate is present, not that it is the right gate in the right
    place.
17. **Move the limit on one run.** Rejected: one run of three faults cannot
    cover five lenses at three depths. Two runs that do are asked for, and
    the limit is provisional in between.
18. **Hash a declaration's own text only.** Rejected: identical text behind
    different modifiers or overrides would be covered once.
19. **Fold in everything a declaration reaches, to any depth.** Rejected:
    one edit low in a shared library would uncover most of the tree, for a
    change whose own review already lists what calls it. Unqualified names
    are folded in because their meaning depends on where the text sits.
    Qualified names are not, because theirs does not.
20. **Check the code against the specification in a pass of its own, after
    the review.** Rejected: the same code would be read twice by two
    readers, and the second would start from the first's conclusions. The
    reader who has the code open is the one placed to say where a rule is
    held.
21. **Fold the specification check into a security read's mark.** Rejected: the
    units of the trial would lose a mark they earned, and the report could
    not say which of the two a declaration still owes.
22. **Wait for the whole specification before any review.** Rejected: it
    puts every review behind the slowest domain. One domain ahead of its
    review is enough, and the order of the pass sets the order of the
    drafting.
23. **Let a behaviour the specification is silent on pass when the reader
    judges it sound.** Rejected: it is how a specification comes to
    describe the code. The owner answers, and the answer is recorded.
24. **A second review in the same grouping.** Rejected: the same cost
    again, from the same angle. A fault that lives in the sequence of two
    correct functions is seen only by following the sequence.
25. **The cross review by the same reader.** Rejected: the second read
    would start from the first's conclusions.
26. **The outside reviewer on every cross review, views included.** Rejected: a
    view moves nothing, and the first review already put it through the
    loop. The read alone is kept for it.
27. **Leave the stored-value cut to the four checks that exist.** Rejected:
    four figures are guarded and the rest are not, and nothing says which.
28. **Review all off-chain code, or leave it to the outside audit.** All
    of it would never finish, and most cannot move funds. An audit of
    contracts rarely reads the keeper or an app's builders. Only the files
    that can move or misdirect funds, found by a generated list.
29. **Prove the facets too, or prove nothing and rely on tests.** A proof
    is practical only on code with no storage and no calls out. Tests
    sample, and the arithmetic every loan rests on is small enough to
    examine in full.
30. **Keep the outside reviewer's security pass as the required second
    read.** Rejected: it is not always available, and coverage would wait on
    something we don't control. It counts whenever it finishes.
31. **Let the reviewer's normal pass stand for the second read.** Rejected:
    it filters out what a reader reports, and it is kept as a mark of its
    own so the report shows which code has had which.
32. **One mark that counts two reads.** Rejected: the report could not say
    which read a declaration still owes, and nothing could check that the
    two were made by different threads.
33. **Count only the declarations' own lines toward the limit.** This was
    the tool's first form. Rejected: a reader reads the comments too, and
    the count came out smaller than the reading.

## 13. Recommendation

Adopt the coverage rule and the ledger, with the specification as the
reader's sixth lens and the cross review as a second cut, each with its own
mark. Run the pass in the private review repository.
Start stages 1 and 2 beside the batch. Review today's facets as their
waves land, and the new facets inside the refactor pass, facet by facet. Block the audit tag on the report, and a mainnet on the launch
check of section 8.

## 14. Build split

| Part | Owner area | When |
| --- | --- | --- |
| The private review repository: created, the reviewer enabled, workflows switched off, the project's threads given access, a read-only token for the launch check | Owner step | First |
| The trial on `ProfileFacet`, with a known-answer unit and the planted-fault run | Security | Started on this repository, continues in the review repository |
| The unit tool: declarations, call graph, base and head, description | Test tooling | Now |
| The rules file and the gate check (section 3.4) | Test tooling builds the check. Security writes the rules. Design rules on a disputed rule | Now |
| The planted-fault run that repeats by itself, the size ladder, the branch clean-up | Test tooling, with the security thread's fault set | With the unit tool |
| The ledger, the report, the CI warning, the entry check | Test tooling | Now |
| The order list, with the batch's changed files | Security, with the batch assembler's file list | Now |
| The pass, stages 1 and 2: the two security reads and the outside reviewer on each unit | Security leads, with a second reading thread. A unit is not read or triaged by a thread that wrote it | After the trial |
| The weekly sweep | Issue hygiene | When the ledger exists |
| The launch check `review findings closed`, the findings report, the `review-finding` label | Governance, with test tooling | Before the pass starts |
| The policy text: the rule, the size limit, the closing lines, the freeze gate | Governance | With the ledger |
| Stage 3a, today's facets | Security leads, with readers from threads that did not write each facet | After each facet's wave has landed |
| Stage 3b, the new facets | The threads that write the new facets, each read by another | With the refactor pass (#3926) |
| The cross review: the unit tool's cut by action, the cross-review mark, the list of declarations on no path | Test tooling builds. Security leads the reading, with a second reader for each unit | After the first reviews of stage 1 |
| The stored-value table and its check | Test tooling. Design rules on a disputed writer | With the gate check (#3944) |
| The specification lens: statements in the description, the trace table, the specification mark, the counts in the report | Security reads. Test tooling builds the table's check and the description | With the first approved domain |
| Off-chain code that can move funds (section 3.7): the scope check, the ledger's file rows, the reading | Test tooling builds the check. Security leads the reading, the deploy scripts first | After the standalone contracts. Before the audit tag |
| Proof of the core arithmetic (section 3.8): the pilot on the interest ledger, then the proofs | Security | After the mutation run's scope is fixed. Before a mainnet |
