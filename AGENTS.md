# AGENTS.md

This file provides shared agent guidance for working in this repository.

## Standing principle — clean architecture, and transparency about funds

**User directive, 2026-09-09.** This outranks convenience, diff size, and
schedule. Where a choice exists, take the architecturally clean approach and
the most transparent presentation of funds and operational detail, **even
when it costs more effort and more time.**

What this means in practice, for reviews and for implementation alike:

- **No shortcut that trades structure for speed.** A layered, modular
  placement that costs an extra file is preferred over a quick inline one
  that muddies a boundary. If the clean version is genuinely out of scope
  for the change at hand, say so explicitly and open an issue — do not ship
  the shortcut silently.
- **Money and state get stated, not implied.** Any surface that touches
  funds, fees, collateral, claims, or a position's lifecycle must say what
  it knows, say what it does not know, and never present a figure or an
  outcome it cannot substantiate. Silence about an unknown is a defect, not
  a neutral omission.
- **Operational posture is disclosed.** Where a deployment's own
  configuration changes what a user sees or can do, the surface says so.
  Hiding a capability behind a flag without telling the reader the flag
  exists is the failure mode this rule exists to prevent.
- **When a doc and the code disagree, the intended-behaviour doc wins the
  argument and the code gets fixed** — unless a human explicitly decides
  otherwise and records the decision. Do not resolve a divergence by
  quietly rewriting the spec to match what was built.
- **Prefer the honest, more expensive answer to the cheap, confident one.**
  A message that admits an unknown age, an unroutable settlement, or an
  intrinsic race is better product than one that implies certainty it does
  not have.

Applies to `#2072` and to every future intent decision of the same shape.

## Root fix first: designs, fixes and reviews

**Owner directive, 2026-12-21**, verbatim: "while designing first check for
root solution (if available), rather than looking to patch at every path.
also see fixing the root, would be fine or not with respect to its all
downstream paths. if such root fix solution is not available or not
possible, then you may look for fixing in the paths."

It applies to every design, every card, every bug fix and every review. It
is the standing principle above applied to where a change goes: a fix at
the root is the clean placement, and a patch in each path is the shortcut
that principle refuses.

**Every design card, design doc and fix carries a "Root check"**, beside its
"Alternatives considered" and "Recommendation":

1. **The root.** Name the one rule, seam or host that every affected path
   passes through: a facet entry, a library, a gate, a keeper step, an app
   hook. If the problem has no single root, say so.
2. **Can the root take the fix?** Yes, or why not: for example, the paths
   need different behaviour by design, or the root fix needs a fresh deploy
   the change cannot wait for.
3. **Every downstream path, found from the code.** List what reaches the
   root by search or from the compiler's AST: callers, self-calls through the
   Diamond, keeper passes, indexer handlers, app reads. Never list them from
   memory or from an older list. Give each path a verdict: works unchanged,
   needs a change (say which), or breaks. A path that breaks means the root
   fix is not ready yet.
4. **Path fixes only when the root cannot take the fix.** Name each path and
   give the reason.

**Then keep the root the root.**

- **One host per rule.** The paths call it; none carries its own copy.
- **A check that refuses a bypass**, where the rule can be stated
  mechanically, as the one-writer checks already do
  (`contracts/script/check-loan-collateral-writer.mjs`,
  `contracts/script/check-lender-side-writer.mjs`) and the permissionless
  steps ledger (`contracts/script/check-permissionless-steps.mjs`).
- **Tests at the root** for the rule, plus one per caller showing that it
  goes through the root.

**When fixing a review finding**, from the first round (owner directive,
2026-12-21, for every builder fixing a Codex finding):

1. Ask whether the finding is one instance of a class: search the diff and
   the code it reaches for the same helper, seam or shape of input.
2. Fix the class at its shared rule, with one test at the root that covers
   the class.
3. Before pushing, check every caller and consumer of that rule. A path the
   root fix would change wrongly keeps its own handling, stated in the reply.
4. Patch the path alone only when there is no root, or the root is out of the
   change's reach, and give the reason.
5. Every reply on a finding names which it was: "Root fix: <rule>, covers
   <paths>" or "Path fix: <reason>".
6. A root fix larger than the change goes in when the class touches funds or
   security; otherwise the instance is fixed, an issue is opened for the root,
   and the reply says so.

**A reviewer reports the class, not only the instance.** When a finding is
one instance of a pattern, the review says so and names the other instances
it can see, so the fix can be made once at the root.

**A review checks it**, in every mode. It flags a change that patches
several paths where one root exists, a root check whose downstream list
misses a path the code shows, and a root fix that breaks a downstream path.
The round-15 root scout in `CLAUDE.md`'s Codex policy stays as the backstop
for a review loop that slipped past this; the aim is that a design never
needs it.

## Every step has an answer: new kinds of position

A design that adds a kind of position, or a new form of one (a loan backed by
several assets, a collection offer, an auction's loan), carries an **action
table**. Why: basket loans reached their wave review with seven steps missing.
Each review had looked for steps that were unsafe. A step that only refuses is
safe, so nobody reported it.

The table has one row for every step anyone can take on that kind of position,
and one for every public read that shows it:

| Step or read | Answer | Built by, or why refused | Keeper pass, or why none |
| --- | --- | --- | --- |
| ... | carried / refused in this version / does not apply | the part that builds it, and the test that walks it; or the reason, and what the person is told | for a step anyone may call: the pass that calls it, or the reason none is needed; for a read or a person's own step: n/a |

1. **List from the code, never from memory.** Start from the exported ABI:
   every open state-changing function and every view that takes or lists the
   position. Where the kind is refused through one error,
   `packages/contracts/src/errorRaisers.json` already names every entry that
   can raise it. That list does not show a step that accepts the position and
   can never act, so read the setters too.
2. **Reads count.** One position of the new kind must not make a read over
   many positions fail, and its token's picture, summary and worth must work.
3. **A setting that can never run on the new kind is refused when it is set.**
4. **Every step anyone may call has someone to call it.** The table names the
   keeper pass for each one, and the row in
   `contracts/permissionless-steps.json` says the same. A `gap` row there is
   an open row here. A pass that walks every position, or collects assets from
   them, handles the new kind or skips it by name; a read that fails on one
   position is not a skip. The contracts cannot show any of this: basket loans
   had liquidation, default and the interest sale built, and no pass that
   started them.
5. **The feature's switch waits for the table.** It stays off on every network,
   the test networks included, until each carried row the switch covers is
   built, a test has taken a real position of that kind through it to the
   end, and the keeper passes the table names are armed on that network.

**A review checks the table in both directions**: a step that works and should
not, and a step the table carries that refuses. A row the code has and the
table lacks is a finding, and so is a step anyone may call with no keeper
answer.

## The specification — what a review checks a change against

The platform's intended behaviour is stated in `docs/CanonicalSpec/`, one
numbered statement at a time (`VLT-001` and the like), wherever a section
there is canonical (its README lists each domain's status), and in
`docs/FunctionalSpecs/` for everything no canonical section covers yet.
Neither is ever written from the code. The rules (CanonicalSpecDesign §15):

- **A pull request that changes behaviour names the statements it
  implements** in its description's "Statements" section, or says "No
  behaviour change", or "No canonical section covers this change" naming on
  the same line the domain the author looked in (a code such as `OFR`). A
  review checks the change against the statements it names, checks that the
  named domain really has no section covering it, and flags a behaviour
  change that names none.
- **Ids 900 to 999 are reserved.** A description, comment or review never
  carries one, nor says what such a statement covers.
- **No builder's pull request edits either folder.** A change to a canonical
  statement is approved by the owner with its design and written by the
  thread that keeps the folder, in a docs pull request of its own whose
  record carries the approval; out-of-date lines in `docs/FunctionalSpecs/`
  go on the owner's list.
- **Where the code and a statement disagree, the code is the candidate
  bug**, as the standing principle above says.

## GitHub Review Commands

Use these command conventions when a PR, issue, or project card asks for an
agent review. The commands are intentionally general so they can be used in
GitHub comments, project-card notes, or chat.

### `@codex review normal`

Perform a standard implementation review:

- confirm the PR matches its issue, card, and acceptance criteria;
- inspect the changed files and relevant surrounding code;
- check correctness, integration with existing patterns, missing tests, docs,
  config, and mergeability;
- run the relevant focused tests or typechecks when practical; and
- post an approval or requested-changes review when the result is clear.

### `@codex review adversarial`

Perform a failure-mode and abuse-case review:

- look for malicious inputs, auth bypass, replay, spoofing, stale config, bad
  defaults, privacy drift, data loss, race conditions, partial failures, stuck
  state, fund-loss paths, and incorrect assumptions;
- stress the PR against edge cases and cross-module interactions; and
- post blockers as requested changes when the issue can affect safety,
  security, privacy, correctness, or recoverability.

### `@codex review full`

Perform both `normal` and `adversarial` review. This is the default command for
cards in `In review` unless the work is clearly low-risk.

Expected flow:

1. Read the issue or project card, especially any Implementation section.
2. Identify linked PRs and any stated merge order.
3. Review the PR changes and relevant surrounding code.
4. Run focused tests/typechecks when practical.
5. Post a formal GitHub review: approve if clean, request changes if blockers
   remain, or comment if the result is informational only.
6. If the PR is approved, checks are green, and merge order allows it, merge it
   and move the associated project card to `Done`.

### `@codex review full security-critical`

Use this for high-risk changes where the extra review cost is justified:

- contracts that move funds or change accounting;
- liquidation, settlement, vault, treasury, oracle, or cross-chain logic;
- auth, admin, keeper, worker, API, privacy, compliance, secret-management, or
  irreversible migration changes.

This means `review full` plus deeper threat modeling, invariant checking,
failure-path inspection, and stricter test expectations.

## Review Depth Defaults

- Docs-only or copy-only changes: `normal` plus light adversarial review for
  legal, privacy, or user-facing misstatements.
- Frontend UX changes: `normal` plus adversarial checks for bad wallet/network
  state, stale data, and unsafe user flows.
- Worker/API/privacy changes: `review full`.
- Contracts/funds/admin/security changes: `review full security-critical`.
- Stacked PRs: review the linked stack and stated merge order, not only the
  currently visible PR.

## Project-specific review profiles

These are project-specific orientations layered on top of the four canonical
modes. When the trigger comment names a profile (e.g.
`@codex review handbook`), Codex should pick up the mode it implies AND the
extra focus areas listed under that profile.

### `@codex review handbook`

Equivalent to `review normal` plus:

- check every cross-reference path in the changed doc resolves — the file
  exists, line / anchor citations are correct, code snippets quoted from
  workflows match the workflow YAML;
- flag stale CI / workflow snippets against `.github/workflows/*.yml`
  (especially cache key shapes + the `detect-changes`-then-guard pattern);
- verify command examples use canonical syntax (Codex triggers from this
  file's §`GitHub Review Commands`; labels from `.github/LABELS.md`;
  forge / pnpm invocations matching `CLAUDE.md`'s "Build & Test Commands");
- treat conflict between the handbook and the source file as a handbook
  bug — flag it for the doc author, not the source author.

Use this for PRs to `docs/procedures/ProjectProcedures.md`, `CONTRIBUTING.md`,
`AGENTS.md` itself, `.github/LABELS.md`, and any other operator-handbook-
class document.

### `@codex review crosschain-deploy`

Equivalent to `review full security-critical` plus:

- cross-check rate-limit values + chain set against
  `docs/DesignsAndPlans/LayerZeroToChainlinkCcipMigration.md` §10
  (capacity 50,000 VPFI, refill ≈5.8 VPFI/s as starting values);
- verify owner = admin multisig → governance timelock on every cross-chain
  contract introduced or modified by the PR;
- confirm `GuardianPausable` is wired on BOTH the send and receive paths
  for any cross-chain message-handling change.

Use this for PRs touching `contracts/src/crosschain/`,
`contracts/script/DeployCrosschain.s.sol`,
`contracts/script/ConfigureCcip.s.sol`, or any token-pool / messenger /
adapter contract.

### `@codex review design-doc`

Equivalent to `review adversarial` plus:

- treat the doc as the spec under review, not as a description of code;
- stress-test the doc against attack scenarios, edge cases, race
  conditions, and operational failure modes BEFORE implementation;
- challenge the trade-offs section — surface trade-offs the doc author
  may have under-weighted or missed entirely;
- check the doc is internally consistent — definitions used uniformly,
  invariants not silently relaxed in later sections;
- propose at least one alternative approach the doc didn't consider;
- check the doc's "Root check" (see "Root fix first" above): a root the doc
  missed, a downstream path its list leaves out, or a path fix where the
  root could take the change;
- check the doc's action table where it adds a kind of position (see "Every
  step has an answer" above): a step or read the code has and the table
  lacks, a refused step with no reason, or a step anyone may call with no
  keeper answer.

Use this on doc-only PRs to `docs/DesignsAndPlans/` — the pattern is to
open a design proposal as its own PR, get a clean adversarial pass on the
DOC, then implement against the ratified spec in a follow-up PR.

---

Profiles are intentionally extensible — when a recurring review pattern
emerges (e.g. "every Stage-N source-tree refactor PR needs the same
focus areas"), add a profile here in the same PR that introduces the
pattern. Profiles compose: a trigger like
`@codex review handbook crosschain-deploy` is a valid request to apply
both focus sets on the same PR.

## Trigger string shape (for human contributors)

Triggers use the form:

```
@codex review <mode> [<profile>]
```

Where:

- **`<mode>`** is REQUIRED and load-bearing — one of `normal`,
  `adversarial`, `full`, `full security-critical`. This is the part
  Codex definitely parses; it drives review depth.
- **`<profile>`** is OPTIONAL and project-specific — one of the
  profile names defined above (`handbook`, `crosschain-deploy`,
  `design-doc`, future additions). Profile keywords are project-
  internal scoping that *may* shape Codex's focus areas; their
  literal effect on Codex's review prompt is not externally
  guaranteed — empirically suspected to be read as context but not
  verified. Always include the explicit `<mode>` even if a profile's
  definition implies one — that way the mode-driven review depth
  applies regardless of how Codex handles the profile keyword.

When a trigger uses a profile suffix, include a short caption directly
underneath it so a reader new to the project doesn't have to look up
project-specific terminology. **Permanent convention** — keep it on
every PR going forward, not just the early ones. The audience is
future contributors (including community PRs) who land cold without
having read this file yet; one inline line of self-documentation is
cheap and discoverable.

Caption template — substitute the actual mode + profile:

> *`<mode>` = canonical Codex mode; `<profile>` = project profile
> (see [AGENTS.md](AGENTS.md)).*

Sub-rules:

- **First trigger in each PR**: always include the caption.
- **Re-triggers later in the same PR** (after a fix push): caption
  can be omitted — the first one is visible above in the same
  thread.
- **Profile-less triggers** (e.g. `@codex review full` with no
  profile suffix): no caption needed — nothing project-specific to
  explain.

## PR Push and Review Trigger Account Procedure

When updating PRs in this repository, keep Git writes and trigger comments
separate so branch protection and attribution stay clean:

- Push code, docs, config, and workflow diffs with the local `Raja4Shekar`
  GitHub account when that account is available. Commits from this path are
  expected to be signed and satisfy the repository's verified-signature rule.
- Use the GitHub connector `vaipakam` account only for posting review trigger
  comments such as `@claude adversarial-review`. Do not use the connector
  to create or update files unless the user explicitly approves that trade-off.
- After every push to an active PR, post the requested trigger comment from the
  connector account. The standing trigger for Claude-only review rounds is:
  `@claude adversarial-review`.
- Do not post Codex trigger comments unless the user explicitly asks for one.
- If a workflow-file change is needed and the local token lacks `workflow`
  scope, stop and ask the user to refresh local auth/scope. Do not fall back to
  connector-created workflow commits when verified signatures are required.
- For monitoring review feedback during active work, prefer the Codex-owned
  single-instance delta poller at `/home/pranav/.codex/scripts/pr-poll-once.sh`
  when it is available; run it for the active PR so it exits on the first new
  PR delta. If the poller is unavailable, fall back to manually polling PR
  comments/checks about every five minutes. Do not add a notification workflow
  unless the user explicitly asks to revisit that approach.

## Grok workspace — standing poller rule (VaipakamGrok clone)

In the **VaipakamGrok** working clone, after **every push + `@codex review …`
trigger comment** (or when opening a PR that already carries the trigger in its
body), **always** start the persistent poller before ending the turn:

```bash
[ -f /tmp/pr-poll-<PR>.pid ] && kill "$(cat /tmp/pr-poll-<PR>.pid)" 2>/dev/null; rm -f /tmp/pr-poll-<PR>.pid
bash ~/.codex/scripts/pr-poll-watch.sh <PR> --interval 120 --initial-wait 60
```

Run in background. The VaipakamGrok clone may also carry a workspace-local copy at
`.grok/scripts/pr-poll-watch.sh` (gitignored); the canonical operator scripts live
under `~/.codex/scripts/`. Use `--no-initial-wait` only when re-arming
mid-session after the trigger already has a 👀 reaction.

## Verification history — what we know about AGENTS.md being read

| Date | Evidence | Conclusion |
|---|---|---|
| 2026-05-20 (PR #108) | Canary string + self-report directive added to AGENTS.md (PR #105), then a PR opened after #105 merged. Codex's review body did NOT echo the canary nor include a self-report block, even though both were in `main`'s AGENTS.md at review time. | AGENTS.md **presentation-meta directives** (canary, self-report block) are NOT honoured — almost certainly intentional prompt-injection defense in Codex's review-body template. The canary mechanism was removed in that same PR as inert clutter. |
| (open) | Substantive probe — add a profile-specific rule violation to a future PR, observe whether Codex catches it specifically because of AGENTS.md guidance. | Pending. Tracked as Issue #106. The probe disambiguates "profile keywords read as substantive context" from "profile keywords ignored entirely". |

Until the substantive probe runs, the project's working assumption is
that **mode keywords are definitely parsed; profile keywords are
suspected-read but unverified**. The trigger convention above is
robust to either case.

## AI Agent Comment Attribution

This project follows a simple, consistent convention for comments generated by AI agents.

### Signature Format

AI-generated comments should end with:

```
🤖 Generated with <Agent Model>
```

**Examples:**
- `🤖 Generated with Grok 4.3`
- `🤖 Generated with Grok 4.3 (review)`
- `🤖 Generated with Grok 4.3 (analysis)`
- `🤖 Generated with Codex (review)`

### When the signature is required

- **Required** when an AI agent is posting from a human account (for example, Grok posting via the `@Raja4Shekar` account). In this case the signature provides necessary transparency because the GitHub author field alone would make the comment appear human-written.
- **Not required** when an AI agent is posting from its own dedicated bot account (for example, Codex posting from its official account). In such cases the author identity already clearly signals that the comment is AI-generated.

The guiding principle is simple: readers should never be left unsure whether a comment was written by a human or generated by an AI.

## Reviewing Pull Requests – Workspace & Branch Guidelines

**Scope of this guideline**:  
This section applies **only** when you are performing reviews from inside the dedicated **Review clone** (`/home/pranav/Codes/VaipakamReview/vaipakam/`). 

It does **not** apply to:
- Reviews done directly on the GitHub website
- Reviews performed from the main development clone (`/home/pranav/Codes/Vaipakam/vaipakam/`)
- Any other environment or workflow

### Rule for Code Reviews (Review Clone Only)

When reviewing a pull request from the Review clone, you **must** fetch the PR branch locally before conducting any meaningful review.

**Critical requirement**: Do **not** begin a deep review of a PR (especially anything beyond trivial changes) without first fetching the PR's branch into the Review clone.

**Recommended workflow** (always run from the Review clone):

**Important**: Always refresh the PR's actual base branch from the remote **together with** the PR branch before reviewing. Most PRs target `main`, but stacked PRs and release-branch PRs target other bases — diffing a stacked PR against `main` would silently fold in the parent stack's changes and mislead the review.

1. Find the PR's base branch, refresh it from the remote, and check out the PR branch:
   ```bash
   BASE=$(gh pr view <PR-number> --json baseRefName -q .baseRefName)
   git fetch origin "$BASE"
   gh pr checkout <PR-number> --force
   ```

   Or as a combined one-liner:
   ```bash
   BASE=$(gh pr view <PR-number> --json baseRefName -q .baseRefName) && git fetch origin "$BASE" && gh pr checkout <PR-number> --force
   ```

   The `--force` flag matters on re-reviews. If the local PR branch already exists from a prior round and the author force-pushed since, plain `gh pr checkout <PR-number>` does NOT reset to the latest tip — it leaves you reviewing stale history. `--force` resets the existing local branch to the PR's current head (per the `gh` CLI docs), so the cleanup-after-review rule below is belt-and-braces against the same-day exception window when you intentionally kept the branch around.

2. Review the PR by diffing against the **remote** base ref, not the local branch — `origin/$BASE` is what step 1 just refreshed; the local `$BASE` branch may still be stale, and `git fetch` does NOT move it. The PR branch's ancestry is NOT rebased onto the new base by these commands; you are *comparing* the PR against the latest base, not running on top of it.
   ```bash
   git diff "origin/$BASE...HEAD"   # three-dot: only the PR's own commits
   git log  "origin/$BASE..HEAD"    # two-dot: PR-only commits
   ```
   This lets you use local tools (`grep`, focused tests, file exploration) on the exact PR code with an accurate base for context.

3. After finishing your review, switch back to `main` (the default working branch in the Review clone — even when the PR targeted a different base):
   ```bash
   git checkout main
   ```

### Cleanup After Review (Review Clone Only)

**Cleanup is mandatory** in the Review clone.

After you have completed your review (or review round), you **must** delete the local PR branch. This ensures that any future re-review of the same PR will always start from a fresh fetch of the latest push, rather than reviewing from a potentially stale local branch.

**This cleanup must be performed only in the Review clone.**

Mandatory cleanup steps (while in the Review clone):

```bash
# Switch away from the PR branch
git checkout main

# Delete the local PR branch (force delete if needed)
git branch -D <pr-branch-name>
```

**Temporary exception during active review:**
During an active, same-day review session on a PR (for example, while you are still discussing and iterating with the author), you may keep the branch temporarily. However, once that review round is complete or at the end of the day, you must clean it up.

**Do not** run these cleanup commands in the main development clone (`/home/pranav/Codes/Vaipakam/vaipakam/`) unless you have your own established personal workflow there.

**Relationship to the "keep merged branches" rule** (auto-memory `feedback_keep_merged_branches.md`): that rule says don't pass `--delete-branch` to `gh pr merge` and don't push-delete merged branches; it scopes to **remote** branches on `vaipakam/vaipakam` (kept for post-merge troubleshooting until the project's final-stage sweep). This guideline scopes to **local** working-tree branches in the **Review** clone — a different lifecycle. Both can hold simultaneously: remote merged branches stay on GitHub; local PR-review branches in the Review clone are deleted after each review round.

### Rationale

- Prevents accidental pollution of the active development environment.
- Enables high-quality, thorough reviews by giving full access to local tooling on the exact PR code.
- Maintains clear separation between "building" and "reviewing".
- Keeps the Review clone lightweight through disciplined branch management.

### Failure to follow this guideline

**Failure to follow this guideline** when working inside the Review clone (i.e., reviewing PRs directly against `main` without fetching the branch) is considered insufficient for anything beyond trivial or low-risk changes.

### Graphify Knowledge Graph

When deeper architectural context is needed during reviews, use the graphify knowledge graph located in the main workspace:
`/home/pranav/Codes/Vaipakam/vaipakam/graphify-out/`

