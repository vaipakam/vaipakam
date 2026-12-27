# Launch check: review findings closed (#3937)

The review coverage pass reviews every piece of contract code in review-only
pull requests opened in a private review repository. Its findings stay
there until they are fixed. This check makes sure none of them is forgotten:
**a mainnet launch is refused until every finding has an explicit end.**

## What refuses a launch

1. A review-only pull request is still open. A pull request counts as
   review-only when its base branch name starts with `claude/review-`. Its
   label and title play no part. A planted-fault pull request
   (`claude/planted-…`) is never counted.
2. A thread on one is unresolved, or is resolved without a closing line.
3. A closing line names a fix commit that is not an ancestor of the commit
   being launched.
4. A card labelled `review-finding` is open, in the review repository or in
   this one.
5. The coverage report is below 100%, and some uncovered declaration does
   not carry a link to the owner's acceptance.
6. The committed findings report is stale, because a thread was added or
   changed after the report was generated, or no report was ever
   committed.

Any part the check cannot read, such as a missing or expired token, a
failed request, or a missing coverage report, is a refusal. It is never a
pass.

## Closing lines

The first line of a thread's last reply must be one of these, and the
thread must be resolved:

| First line | Means |
| --- | --- |
| `Closed: fixed in <commit>` | The fix is that commit. It must be in the code being launched. |
| `Closed: refuted` | The reply quotes the code that disproves the finding. |
| `Closed: accepted by the owner` | The finding is left as it is. The reply must link the owner's own words. |
| `Deferred to #<n>` | Still open, until card `<n>` in the review repository is closed and carries `review-finding`. |

The commit message of a fix in this repository is written in neutral words.
The only link between the fix and its finding is the closing line in the
review repository.

## Where it runs

- **Release gate:** the `review findings closed` job in `mainnet-gate.yml`.
  `mainnet-gate-full` requires it to pass.
- **Mainnet deploy:** `deploy-mainnet.sh` runs it in the gate at the top of
  every broadcasting phase, against the checkout's `HEAD`.
- **Weekly:** `review-findings.yml` runs it on Thursdays in report-only
  mode. That run never fails.

This repository is public, so every run here prints only the verdict and
the counts per area: open pull requests, unresolved threads, threads with
no closing line, fixes not launched, open deferrals and closed threads. It
never prints the text of a thread or a card, and it uploads nothing.

## The findings report

```bash
REVIEW_REPO=<owner/name> REVIEW_REPO_TOKEN=<read-only token> \
REVIEW_COVERAGE_JSON=<coverage json> \
  node .github/scripts/review-findings-check.mjs --report /path/outside/this/repo/findings-report.md
```

The same command produces both the verdict and the report, so the auditors
read the same report the launch was judged on. Every finding appears in the
table, read from the threads and never edited by hand. The report also
embeds a digest of the thread set.

Commit the report to the review repository only, on the `review-records`
branch at `findings/findings-report.md`. The check compares its digest with
the live threads. To use a different branch or path, set
`REVIEW_REPORT_REF` and `REVIEW_REPORT_PATH`. Never commit the report to
this repository or attach it to a public run.

## The coverage report input

The check reads the coverage tooling's JSON from `REVIEW_COVERAGE_JSON`:

```json
{ "covered": 0, "total": 0,
  "marks": ["firstRead", "secondRead", "reviewer", "specification", "crossReview"],
  "uncovered": [ { "declaration": "<src path>:<label>",
                   "ownerAcceptance": { "reason": "...", "owner": "..." } } ] }
```

Both counts are in bytes of normalized declaration text. `covered`
counts the text that carries every mark in `marks`, and `total` counts all
of it, so full coverage means the two are equal. The check refuses a report
whose `marks` leaves out one of the five shown here. Every
declaration that lacks a mark appears in `uncovered`. Its
`ownerAcceptance` is `null`, or the entry from
`contracts/review-coverage/accepted.json`. Any other fields the tool
writes are ignored. In the workflows, the file
comes from `node contracts/script/review-coverage.mjs report --json <path>`.
Without that file the check refuses.

## Owner steps

- Add the secret `REVIEW_REPO_TOKEN`, a read-only token on the review
  repository, to two environments: `main-only` (the scheduled report) and
  `release-gate` (the release gate). Never add it at repository level
  (ProjectProcedures §7.7). Add the repository variable `REVIEW_REPO` with
  its owner/name. Keep the token alive: an expired token stops every release
  gate run and every mainnet broadcast.
- For the mainnet deploy, export the same two values, plus
  `REVIEW_COVERAGE_JSON`, in the deploy shell.
- Create the `review-finding` label in both repositories.
