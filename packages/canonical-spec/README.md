# @vaipakam/canonical-spec

The tools of `docs/CanonicalSpec/` (#3948): the folder check, the test catalogue, and the tags with their gap report. The design is
`docs/DesignsAndPlans/CanonicalSpecDesign.md`, §3 (the blocks) and §4 (what
the check refuses). This package has no dependencies.

```bash
node packages/canonical-spec/bin/check.mjs                  # folder mode, docs/CanonicalSpec
node packages/canonical-spec/bin/check.mjs --draft <paths>  # draft mode: files or folders
  --held <dir>     also read the held statements kept in the private records
  --neighbours     print the neighbours report (statements on one model step)
  --hashes         print each statement's approval hash, for the record's Approved column
  --wording <file> the wording list (default: wording.json in the folder)
pnpm --filter @vaipakam/canonical-spec test
```

Exit 0 when nothing is refused, 1 on any finding, 2 on a usage error. Each
finding prints as `file:line: [rule] message`.

**Draft mode vs folder mode.** In draft mode a new record entry may name what
raised it and carry no approval. Folder mode needs the owner's approval hash
on every entry, and every entry's source is a document (a code and a quoted
section, or "Same …" for the row above's document) or the owner's approval by
date; an entry whose only source is what raised the statement (a threat or
mistake id, a model row, the conflict read) is a draft note, not a source. A domain the README marks `complete` may owe nothing to
another domain.

The parser **fails closed.** It reports any line under a statement or model
heading that it cannot read, with the file and line, and never skips it. A
skipped statement would owe no tests, and nobody would notice it was gone.

## The blocks

### Statement

```markdown
### VLT-012 · refusal

**Who:** the vault's owner.
**When:** a withdrawal asks for more than the free balance.

The withdrawal is refused, and nothing moves.   ← the body, at most 8 lines

- **Refused as:** more than the free balance.
- **Tests owed:** the defaults for a refusal.
  a continuation line is indented two spaces.
```

- **Id.** The id is three capitals, a hyphen and three digits. Ids 900–999 are
  held statements (`### VLT-912 · never · held`), which are kept in the
  private records.
- **Kinds and their required parts.** Every kind needs **Tests owed**. The
  other required parts depend on the kind:

  | Kind | Required parts |
  | --- | --- |
  | rule | none |
  | refusal | Refused as |
  | fund movement | From, To, Comes to rest in, Amount, Rounding |
  | authority | Held by, Changed by |
  | setting | Parameter |
  | never | Against (a threat id, `VLT-T01`), Watch |
  | always possible | From, By, Except under |

  **For the mistake** is optional and names the mistakes the statement
  answers. **Refused for** belongs to a refusal alone, and once the glossary
  lists the parties every refusal must carry it: the complete list of
  the parties it is refused for, by glossary party name, separated by
  semicolons (a qualified party, such as a flagged owner, is its own party).
  Conditions such as a pause are dimensions of the model, not parties.
  Once the glossary carries its "Short name | Party | Means" and "Qualifier | Means" tables, an
  entry is `<short name>` or `<qualifier> <short name>`, its key is the entry with spaces as
  hyphens (`flagged-owner`), and the check refuses a name or qualifier the tables lack. An
  authority then owes `functional other-caller.<short name>` for each other caller. With a
  "Role on" column (`| Short name | Party | Role on | Means |`), those are the parties whose
  role is on the same thing as the holder's, and a stranger; a party whose role is on "any"
  (a caller, a sender) is never one. Without it, every party but the one its
  "Held by" names (the longest name read first, so "the guard's owner" is not also a vault's
  owner), and less the side that party holds: a lender or a borrower is also its position's
  holder. "caller" is named only with a qualifier ("flagged caller") and is no other caller of
  its own. The check then also refuses "guardian" with no record before it (write the guard's
  or the register's guardian; once a statement has named one, or written "the guard's owner, and
  its guardian", the bare word may follow) and "waiting signer" (write "nominee"). A refusal
  that does not turn on who asks says "**Refused for:** anyone." as its sole entry: no party
  split, and not marked "parties not split".
  A refusal that many models cite lists the parties of all its steps. A model's refusal row
  scopes it to the parties of its own step by naming them after the id, in the same form:
  "A flagged owner or recipient, PLT-060 for flagged owner; flagged destination". The step then
  owes a test for those parties alone, and the check refuses one that the statement's own
  **Refused for:** does not list. A row that names none keeps the statement's whole list.
  A party that every citing row scopes out still owes one test, keyed by the party alone.
  An entry "anyone but A, B" stands for every party whose "Role on" is that of A, the first
  party it names, with each one's waiting and former forms, and a stranger, less the parties it names;
  other entries beside it add parties. A qualifier's "Used with" column lists the parties it
  may qualify ("any party" for all). **Holds through** is optional on an always possible: the
  glossary conditions (a "Short name | Condition | Means" table) the statement holds through,
  separated by semicolons (a bracket after one, "paused (a repayment)", names the step that
  holds through it), each owing a `functional` and a `path` keyed by the condition; its
  starting states are prose, so they are marked "states not split" and stay open until "From"
  names a model's states.
- **What the text may not contain.** No figures (name a `PRM-NNN`), no dates,
  no issue or PR references, no words of history and no code or code-shaped
  words. Use the glossary's terms instead of the words it lists, and avoid
  any phrase on the wording list. No line may run past 100 characters; a table
  row is exempt.
- **Referring to other statements.** A reference is to an existing id. A
  reference to a domain not drafted yet takes the owed form,
  `(DPL owed: where the treasury is)`, and is listed in that file's Owed
  table.
  Once statements of the owed domain are in the checked set and the domain is
  not complete, the check prints a **notice** (it never fails on one): the
  promised statement may exist now and the line may be due its id. A domain's
  own owed lines name its later sections and get no notice.

### Mistake

`### VLT-M15 · title`. At least one statement must answer each mistake through
**For the mistake**, and no mistake may be answered by more than one. The
part says how it answers it: refuse, bound, undo or warn only.

A draft mistake whose answer belongs to a section not drafted yet carries
`**Waits for:** <section>` (for example `**Waits for:** vault section 5`). It
stays in the files the check reads and is counted in the summary as waiting,
so it cannot drop out of sight. It is accepted while nothing answers it, and
the mark is refused once a statement does. In folder mode a domain the README
marks `complete` may hold no waiting mistake, so the mistake list lands in
the folder with its domain and the domain cannot close with one waiting.

A mistake answered by a statement names it on the list:
`**Answered by:** VLT-102.` The line must agree with the statements' own
**For the mistake** parts both ways: every id it names exists and answers that
mistake, and every statement answering it is named. A mistake carries
**Answered by** or **Waits for**, never both. In folder mode an answered
mistake must carry the line; a draft list may leave it out.

### Lifecycle model

```markdown
### Model: a loan

**States:**
- Open (start): offered and not yet taken.
- Repaid (end): nothing is owed.

**Steps:**
| From | Step | Who | Guarded by | To |

**Refusals out of state:**
| Step | Refused by |

**Dimensions:**
| Dimension | Values | Named by |

**Accounts:**
- the lender's vault
```

A refusal out of state that is the state itself, not a condition of the step, names the
state it is refused from: `| Grant | From Open: while one is open, VLT-062 |`. The catalogue
then owes its test from that state alone, where a row naming no state owes one from each state
the step runs from.

The check refuses any of these:

- a state named in a row that is not in the States list;
- a refusal out of state that names a state not in the States list, or one its step runs from;
- a row, a refusal out of state or a dimension that cites no statement, or
  cites one that does not exist;
- a step with no refusal out of state;
- two rows it cannot tell apart (same From, Step and Who, guarded by the same
  statements);
- a state that no route from the start state reaches.

A fund movement's **Comes to rest in** must be one of the accounts a model of
its domain lists.

### Tables

| Table | Columns | Where |
| --- | --- | --- |
| Record | Id, Mark, Sources[, Approved] | the record file; every statement has exactly one entry, and in folder mode an Approved hash |
| Retired | Id, Retired by | a retired id is never reused |
| Owed | Owed, Cited by | every owed reference |
| Parameters | Id, Name, Value | the only place a figure appears; one row per parameter (per-network values are columns) |
| Glossary | Term, Meaning, Instead of | the words a statement uses instead |

Every row has its header's cell count. A record or retired row's id is a
statement id (`VLT-001`), a parameter row's id a parameter id (`PRM-1`), and a
record row's mark, an owed row's two cells and a parameter's name and value
are never empty: a row a later rule keys on is refused by name, never read as
a missing entry.

### Wording list

```json
{ "salt": "<hex>", "refused": { "*": ["<hash>"], "VLT": ["<hash>"] } }
```

Each hash is `sha256("<salt>:<phrase>")` over the phrase, lower-cased and
with its punctuation stripped. The check compares runs of one to three words.
The list holds only hashes, so the refused words do not appear in the
public tree.

### Approval hash

`--hashes` prints the first 16 hex characters of the SHA-256 of a statement's
heading, Who, When, body and parts. Editing any of them changes the hash. The
record's Approved column must then be signed again, or folder mode refuses
the statement. Folder mode also refuses an entry with no hash at all.

### Held ids

Ids 900 to 999 are held statements, kept in the private records. A check run
without `--held` never reports a reference to one as missing, in a statement
or a model. A retired held id is still refused. A held statement released
(its `held` mark removed) keeps its id; an id is never renumbered. A heading
or table inside a fenced code region is an example and is never read.

### Figures in models

A model's states, step names, who, dimension values and accounts carry no
figure or date either: a limit lives in the parameters table.

## The catalogue

```bash
node packages/canonical-spec/bin/catalogue.mjs           # refuse a stale catalogue (CI)
node packages/canonical-spec/bin/catalogue.mjs --write   # write docs/CanonicalSpec/catalogue/
node packages/canonical-spec/bin/catalogue.mjs --list    # every obligation id
```

`docs/CanonicalSpec/catalogue/<domain>.md` is generated from the statements and the models,
and from nothing else (design §10). Each test owed is one **obligation**, with an id made from
the content of the specification:

    <statement id> <kind of test> <key>        VLT-125 functional lien.bind

A statement that owes one test of a kind has an empty key (`VLT-001 unit`). What each kind owes:

| Kind | Obligations |
| --- | --- |
| rule | `unit` · `functional` · `process <model>.<step>` for each model step it guards (or one `process`, on some path) |
| refusal | `functional <model>.<state>.<step>.<party>` for each refusal out of state it gives: one for each state the model runs that step from (or the one state the row names it is refused from), and for each party in its optional **Refused for:** (or one `functional`, or one per party). Without **Refused for:** the key stops at the step, and the gap report and trace pages mark the obligation "parties not split" and never count it as carried |
| fund movement | `unit limits` · `unit rounding` · `functional` · `example` · `balance <model>.<step>` for each step it guards (or one `balance`) |
| authority | `functional holder` · `functional other-caller` |
| setting | `unit at-low` · `unit past-low` · `unit at-high` · `unit past-high` · `functional delay` · `deploy value` |
| never | `invariant` · `abuse <threat id>` for each threat in **Against** |
| always possible | `path <condition>` · `functional <condition>` for each condition in its **Holds through:**, marked "states not split" until its starting states are a model's, and `walk`. Without **Holds through:**, one `path` and one `functional`, marked "states and conditions not split". Neither mark counts as carried |

- **Tests owed** text after "the defaults for a <kind>" is one more obligation, `extra`. A
  **Tests owed** that does not name the defaults owes that text alone.
- A statement cited by the rows of two models owes `process joint.<a>+<b>`.
- A party that cannot exist at a place owes no refusal test there: one would show the place,
  not the party (owner decision 2026-12-09). The glossary's table "Where | Cannot be | Ruled
  out by" names each place (`<model>: <state>`, `<model>: <state>, <step>`, or a refusal's id
  where no model cites it), the parties, and the statements that rule them out. The catalogue
  drops those `functional` obligations and owes one `cannot <place>.<party>+<party>` for each
  row, under the first statement the row cites: a test that none of the row's parties can be
  brought into being there. The check refuses a row whose place, party or statement does not
  resolve, a reserved id, and a party that rules out no obligation.
- Each model owes the path runner (§10.3 items 1 to 6), under the id `model:<name>`:
  `step <from>.<step>` for each row, `refused <state>.<step>` for each step from each state
  with no row for it, `pair <row>><row>` for each two steps that may follow one another,
  `route <row>>…` for each route from the start state to an end state that repeats no state,
  `dimension <row>.<dimension>=<value>` for every value on every step guarded by a fund
  movement, and `dimension-pair <row>.<a>=<x>,<b>=<y>` on each other step for every pair of values of two dimensions.
  A dimension's values are split by semicolons where it has any, else by commas.
  A model with more than 5,000 routes is refused rather than listed in part; split the model.
- Held statements are left out: their tests carry their tags in the private records.

Keys are slugs: lower case, words joined by hyphens, a leading article dropped
(`a lien` → `lien`, `Pay the other side` → `pay-the-other-side`).

## The tags and the gap report

```bash
node packages/canonical-spec/bin/tags.mjs                         # refuse a tag that names nothing
node packages/canonical-spec/bin/tags.mjs --report gap.md         # and write the gap report
node packages/canonical-spec/bin/tags.mjs --json tags.json        # and every tag read
```

| Where | The tag |
| --- | --- |
| A contract test or invariant | `/// @custom:spec VLT-014 functional locked.owner` on the test function, one per obligation |
| Contract code | `/// @custom:spec VLT-014` on the function or error that implements the statement |
| Any other test | the obligation first in its title: `it('[VLT-014 functional locked.owner] …')` |

The Solidity tags are read from the compiler's syntax tree, by solc 0.8.29 stopped after parsing
(no imports resolved, no build). It is `$SOLC`, or forge's own copy. Only tracked files under
`contracts/src` and `contracts/test` that mention the tag are parsed. The other tests are the
tracked script (JS or TS) that holds a tag's opening, whatever its runner calls it, read from its text: an `it` or `test` call with only a test's
own modifiers (`.only`, `.skip`, `.each(table)`, `.skipIf(cond)` and the like), skipping comments, strings
and regular expressions. A suite (`describe`) or a step is not a test, and a tag on one is refused.

A tag is refused when:

- it names an id that does not exist, is retired, or is held (900 to 999);
- in a test, it names no kind, or a kind and key that match no obligation in the catalogue. A tag
  with no key counts only where that kind's obligation has an empty key;
- in code, it names a kind (code names the statement alone);
- it is a `@custom:spec` outside the documentation of a function or an error, or a `[XXX-NNN`
  in a test file that does not open an `it(` or `test(` title.

The gap report lists, for each obligation, the tests that carry it, and every obligation with
none. CI writes it and keeps it with the run; it is never committed.

## The trace pages

```bash
node packages/canonical-spec/bin/trace.mjs --out trace/                         # the pages
node packages/canonical-spec/bin/trace.mjs --out trace/ --results forge.json \
  --results vitest.xml --verdicts review.md                                    # with a run's files
```

One page per statement: the statement, each obligation it owes with the tests that carry it and
each test's last result, the functions and errors that cite it, and the review verdict. `index.md`
lists every statement with its counts, and `code.md` is the reverse view, each function or error
and the statements it cites. Results are read from forge's JSON (`forge test --json`) or JUnit XML
(vitest, playwright); verdicts from a "Statement | Verdict" table or a JSON object. Whatever a run
does not supply is written as "not in this report", never left blank. `--out` holds one run's
pages and nothing else: a directory an earlier run wrote is emptied first (so a public run never
keeps a private run's page), and any other non-empty directory is refused. The pages CI publishes say only
whether a statement has been reviewed, never the verdict, and leave every held statement out:
no page and no id in the reverse view. `--private` writes the private copy, with the verdicts as
given and the held statements in; never publish one. CI builds the pages on every
run and keeps them with the run; they are never committed.

## The pull-request check on tagged code

```bash
node packages/canonical-spec/bin/pr-check.mjs --base <sha> --body body.md [--selection sel.json]
```

It reads the changed lines of `contracts/src` against the base, on both sides, and finds every
function or error carrying `@custom:spec <id>` whose lines the change touches, added, edited or
removed. Each such id must be named in the description's "## Statements" section; an id named
elsewhere in the description does not count. The selection file lists the contract tests and the
other tests that carry the reached statements, and CI runs those contract tests. The other tests
are listed, not run, since they run in their own jobs anyway.
