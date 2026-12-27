# Prose gates

The blocking gates in this directory are the ones listed below — **the list is
the count**; there is deliberately no number in this sentence to keep in sync
with it. An earlier revision opened "**Two** blocking gates live here", and
adding the third made that wrong in the same commit, in the handbook whose
whole subject is prose nothing re-checks. `check-cron-slots.mjs` exists because
one number was restated in ten places and all ten were wrong together (#1977);
finding its own count stale here, one gate later, is the argument for the gate
rather than a footnote to it.

They exist for the same reason — prose has no compiler, so a rename, a removal,
or a copied number leaves behind text that nothing checks.

1. **No operator runbook may cite a directory that no longer exists** —
   `docs-citations.mjs` + `check-docs-paths.mjs` (below).
2. **The #687-A VPFI buy surface must not be described as live again** —
   `check-excision-residue.mjs`, a count-and-digest RATCHET rather than a ban.
   Scope is PROSE FILES ONLY — the Markdown family and plain text — minus the
   historical-narrative directories (owner decision 2026-10-16, #1734): prose
   normalization means nothing in code, data or container formats, and applying
   it there produced false positives on a blocking check. Code, app copy in
   source files, shell help text, config and PDFs are therefore NOT checked by
   it. Markdown is read through the standard parsers (micromark with GFM, and
   the parse5 tokenizer for the HTML in it; `packages/lib/src/markdownProse.mjs`,
   #1732 / #1758), and matching is on the normalized text of each rendered
   block, so the prose spelling "VPFI buy adapter" is caught alongside the
   identifier `VpfiBuyAdapter` while two separate blocks never fuse. Each file's
   mention count AND a digest of the blocks holding the mentions (with their
   headings) are pinned in the script, so growth, cleanup, and equal-count
   substitutions all fail — each with its own message telling you which. Exclusions are directory-level only for genuinely archival trees;
   anywhere the surrounding tree is still active they are per-file. When it
   fires: read the mention; fix the text if it presents the removed surface as
   live, or re-pin if it is a deliberate retraction note. Install its parsers
   once with `pnpm install --filter @vaipakam/lib`, run it with
   `node .github/scripts/check-excision-residue.mjs`, and regenerate the ledger
   with `--write-pins` (which keeps existing reasons — review the diff, and
   treat any reason still reading `UNTRIAGED` as unread).
3. **No file outside the authority may restate how many of the account's five
   Cloudflare cron triggers are spoken for** — `check-cron-slots.mjs`. The one
   place that states it is [`docs/ops/CloudflareCronSlots.md`](../../docs/ops/CloudflareCronSlots.md),
   which carries the timestamp it was last read from the account. Stating the
   CAP is fine and deliberately permitted; stating the OCCUPANCY is what
   fires. It has three modes:

   ```bash
   node .github/scripts/check-cron-slots.mjs             # offline: the scan + the authority's self-consistency
   node .github/scripts/check-cron-slots.mjs --selftest   # the gate's own fixtures
   node .github/scripts/check-cron-slots.mjs --live       # diff the inventory against the ACCOUNT
   ```

   CI runs the first two. `--live` needs `CLOUDFLARE_API_TOKEN` +
   `CLOUDFLARE_ACCOUNT_ID` (Workers Scripts read; it makes no writes) and is
   the **only** mode that can tell whether the inventory is current — a green
   offline run means "nobody re-copied the count", not "the count is right".

All of these run in `release-notes-drift.yml`.

**The board-reconcile files here are not prose gates**, and are listed apart
so the count above stays honest:

- `board-reconcile-list-step.selftest.sh` holds fixtures for the `List board
  items` step of `project-board-reconcile.yml`. It extracts that step from the
  workflow — never a copy, so the fixtures cannot pass while the real step
  drifts — and runs it against a stubbed `gh` (and a stubbed `sleep`),
  asserting what the step prints and does when the listing is refused,
  succeeds, fails partway through a paginated read, returns a trace in a
  format it does not recognise, comes back truncated, is rate limited and then
  refilled, is rate limited with a reset further away than the step is willing
  to wait, or is rate limited again after waiting.
- `alert-issue-step.selftest.sh` does the same for the shared alert job
  (`alert-issue.yml`): which state a run is in, which steps that state
  reaches, when an open condition is announced again (on the issue and in the
  chat), and that an unreadable issue is an error (#5124). It runs from
  `alert-issue-fixtures.yml`. A checker that uses the alert job writes
  `judged=all`, `some` or `none` to its step outputs with every verdict.
- `gh-trace-ratelimit-wait.sh` is what that step calls to decide whether to
  wait: it reads a `GH_DEBUG=api` trace and reports whether the LAST response
  matched a rate-limit shape it supports, and how long to wait. It exists
  because `/rate_limit` does not report the bucket a GraphQL request is
  metered against (#2129) — the failed response itself, its status, headers
  and body, is the only trustworthy evidence of the limit. **The rule — the
  one shape it recognises, how the wait is derived and bounded, and the
  misses it accepts by name (a secondary limit among them) — is stated once,
  in the `THE ONE SHAPE` comment block inside the script's `analyse`
  function, directly above the code that applies it, and is not repeated
  here.** Three
  review rounds on #2149 found every paraphrase of it, in this file and the
  handbook, drifting from the code; one statement, where the self-test can
  hold it to account, is the fix. `--selftest` runs those fixtures, and the
  step fixtures above run the script as-is, from a copy of the real file,
  never a stub — under a stubbed clock, so no assertion depends on how long
  the runner took between two reads of `date`.

- `board-label-sync.mjs` is the script behind `board-label-sync.yml`, which
  mirrors the `priority:*`, `stage:*` and `thread:*` labels onto the issue
  fields `Priority`, `Stage` and `Thread` — fields defined for the
  repository's owner, whose values live on each issue and which the
  `@vaipakam-labs` board views group by. Labels are the source of truth
  (`.github/LABELS.md`, Owner Labels). It runs on the workflow's own
  `GITHUB_TOKEN` (`issues: write`): values are read from each issue object
  and written through the REST issue-field-values endpoints, and the field
  definitions come from GraphQL `Repository.issueFields`; the script's header
  cites the documentation for each. It also fills the DATE issue fields
  `Start Date` and `Target Date` on every issue and pull request, open or
  closed (rules in `.github/LABELS.md` and the script's `DATE_FIELDS`): a
  pull request's dates come from the listing; an issue's Start date, and the
  last close of a reopened issue or pull request, from the REST timeline,
  read only while the item needs it, at most `MAX_TIMELINE_READS` requests a
  run, cached nowhere, and never planned from when read only in part. Its decisions are one pure function,
  `planWrites(issues, fields, context)`; the definition listing pages through
  an injected transport; and a failed request is classified by
  `gh-trace-ratelimit-wait.sh` run as-is, so the wait-and-retry-once rule is
  the reconcile job's, not a copy. `board-label-sync.selftest.mjs` pins the
  planner (labels added, changed and removed; case-insensitive option
  matching; two labels of one family; a missing field, wrong-typed field or
  missing option; a closed issue), the dates (Start from a PR, from the first
  `stage:building` or from neither; pull requests; closed versus open Target;
  a reopen clearing only the job's own value; no rewrite of an unchanged
  value; the timeline and write caps and the remaining count), the REST value
  parsing, the definition
  pagination, the write requests (sets batched per issue, clears as deletes,
  never the replace-all PUT) and the rate-limit rule, the last against the
  real parser.

They run in their OWN workflow, `board-reconcile-fixtures.yml`, not with the
gates above. Convenience would have put them in theirs; they are an operational
check on the board automation, and filing them under documentation would make a
board regression present as a docs failure.

It exists because that step's failure branch is a diagnostic, and a diagnostic
only executes once something else is already broken. This one reported a
healthy `5000` from `/rate_limit` beside gh's opaque `unknown owner type` for
four consecutive runs while saying nothing that distinguished "wait for the
limit" from "fix the secret" — two causes needing opposite responses (#2129).
Nobody notices a diagnostic that has stopped diagnosing until they need it.

```bash
bash .github/scripts/gh-trace-ratelimit-wait.sh --selftest
bash .github/scripts/board-reconcile-list-step.selftest.sh
node .github/scripts/board-label-sync.selftest.mjs
```

The path checker is two files, both small, plus the parser they read through:

| File | Role |
| --- | --- |
| `docs-citations.mjs` | scope + extraction — which documents, and which fragments look like path citations |
| `check-docs-paths.mjs` | adjudication — the two rules, and the criterion any future rule must meet |
| `packages/lib/src/markdownCitations.mjs` | the CommonMark reading of a document's links, code spans and code blocks (#1486) |

It runs after `pnpm install --frozen-lockfile --filter @vaipakam/lib`, which
installs the parser.

It exists because of a specific observation: when the same defect shows up in a
new document each review round, that is a class, and a class cannot be closed by
fixing instances. Code classes can be closed with a type. Prose classes cannot —
nothing tells the author of a rename which documents mention the old name — so
the only durable close is a machine that re-checks on every change. The Stage 3
refactor left 147 references to the removed `frontend/` across 39 documents
(#1462).

```bash
node .github/scripts/check-docs-paths.selftest.mjs   # the gate's own fixtures
node .github/scripts/check-docs-paths.mjs
```

Wired into `.github/workflows/release-notes-drift.yml` on pushes to `main` and
on **every** pull request. No `paths:` filter: any tracked file can be the
*target* of a citation, so deleting one makes a document stale without touching
that document, and a filter listing inputs can never enumerate that.

## The admission criterion

Until #1486 the extractor was **deliberately loose**: it found links and code
spans with regular expressions, over-matched, and handed the adjudicator
fragments that were not citations at all. A precise markdown extractor is a
real parser or nothing, and eleven rounds of review on #1467 demonstrated that
patching patterns toward precision does not converge. Links and code spans now
come from a parser; the shell words taken out of command text are still loose
on purpose, because no parser knows which of them are paths.

The correctness burden therefore sits with the rule:

> **A rule may ship here only if its finding is a real defect of the document
> text even when the fragment it fired on is malformed.**

(Round 12 falsified a stronger earlier wording — "over-extraction cannot make
the rule fire". It can: a malformed non-link such as `[x](frontend/ghost"x")`
extracts a fragment starting with the dead name, and the gate fires. But the
text it fired on genuinely names the removed directory, which is the defect
itself — the finding stays truthful. Immunity holds only for exact equality;
truthfulness under over-extraction is the property that survives.)

Rules come in two shapes, and they react to a loose extractor in opposite ways:

| Shape | Question | With a loose extractor |
| --- | --- | --- |
| **closed-world positive** | does this fragment contain one of these two known-dead names? | a hit means the text really names the dead directory — defects cause **misses**, never a finding about nothing |
| **open-world negative** | is this fragment absent from the tracked tree? | every junk fragment is absent — defects become **false alarms about nothing** |

The removed-directory rule is the first shape. The review record bears the distinction out
exactly: all six extraction defects found on #1467 became false alarms *only*
through an open-world rule, and five of seven adjudication defects landed on one
too — including 44 frozen false findings from a single dot-directory bug.

A miss is a smaller harm than a false alarm here, because a check that cries
wolf is one people learn to ignore, and then it protects nothing.

**Three open-world rules were built on #1467 and deferred**, each needing a
precise extractor:

- does-it-exist against the tracked tree — **#1486, shipped**
- non-canonical `/app/…` URL citations — **#1479**
- secrets reaching a command's `argv` — **#1472**

Each was deferred separately, on its own judgement call, before anyone noticed
they fail the same test. That they fall out of one criterion is the evidence the
criterion is real rather than a rationalisation.

#1486 shipped the way the criterion said it would: a parser **behind**
`docs-citations.mjs` (micromark with GFM, in
`packages/lib/src/markdownCitations.mjs`), not tighter patterns in front of it.
Links and code spans now come from the parser and are marked `whole`; the shell
words taken out of command text stay loose on purpose and are not. The
does-it-exist rule reads only whole sites, so it never meets a guess. It also
reads a code span as a path claim only when the span starts at a tracked
top-level entry (`contracts/…`, `docs/…`), and skips one starting `./` or `../`,
which is relative to a working directory rather than to the document. A path
the committed `.gitignore` files ignore is exempt, so a runbook can still tell
the operator to create `contracts/.env`.

## Why it gates at zero, with no baseline

Earlier revisions of this PR carried a ratchet — a committed baseline of finding
identities, a growth guard, rename detection, per-finding fingerprints. All of
it existed for one reason: the check was red on arrival, and the backlog was
assumed unclearable.

**The platform is pre-live, which makes that assumption false where it counts.**
The operator-facing slice was 72 citations across 6 runbooks with knowable
targets, so it was *fixed* rather than frozen. With the gated scope clean, the
baseline, the ratchet, and the follow-up card to flip it into a gate are all
unnecessary. A failure now always means a **new** stale citation.

That is a stronger bar than the ratchet ever was, and about 700 fewer lines.

## Scope

`docs/ops/` — where a stale path costs a person real time, and the slice that
has actually been cleaned.

The wider doc set still holds ~137 stale citations, in design docs and closed
to-do entries. Some of those **must not** be rewritten: `Stage3WorkerSplitPlan.md`
*documents* the removal of `ops/hf-watcher`, so it has to name it. Clearing what
should be cleared is **#1462**, and doing so is what allows this scope to widen.
Widening it before then would just re-create the red-on-arrival problem the
ratchet was invented to paper over.

## Maintaining it

`REMOVED_DIRS` in `check-docs-paths.mjs` is the one manual list. Add an entry
whenever a directory is deleted or moved — the person doing the rename is the
only one who knows it happened, and everything downstream is derived.

**Run `git ls-files <dir>` before adding one.** `ops/lz-watcher/` was listed
there while still fully tracked — 16 files, its decommission recorded as
deferred — which made two live citations read as nonexistent. The check
asserting a fact the tree contradicts is the one failure this rule can still
have, and it is a human one.

## What it does not do

Stated because a green run is not a proof, and treating it as one is the failure
mode this exists to prevent:

- It closes *staleness of removed directories*, not general accuracy. A path
  that exists but is the wrong one reads as fine.
- A stale name in a citation form the loose extractor misses is not caught. That
  is the deliberate trade above: misses over false alarms.
- Nothing outside a code span or a link destination is examined. Prose
  legitimately contains the word "frontend", and a bare-word rule would fire on
  ordinary English.
