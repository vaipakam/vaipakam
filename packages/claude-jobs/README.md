# @vaipakam/claude-jobs

The repository's own Claude API jobs: the translation scripts in `packages/i18n` and the daily release-notes intro. One price table (`src/pricing.ts`), one spend ledger (`src/ledger.ts`) and one runner (`src/run.ts`, single requests or the Message Batches API).

- Every request is priced at its worst case before it is sent; one that would pass the cap is refused with `BudgetExceededError`.
- Every request's real cost goes to a JSON-lines spend log (`CLAUDE_JOBS_SPEND_LOG`); `spend-summary` turns it into the run summary.
- The cap is `--budget-usd`, else `CLAUDE_JOBS_BUDGET_USD`, else 5 US dollars per run.
- Model output is held to the repository's wording rules through `packages/lib/scripts/check-wording.mjs` itself (`loadWordingCheck`), scoped by the file the output is written to.
- The key is read from `ANTHROPIC_API_KEY` by the SDK and never printed.

Workflows: `.github/workflows/translations.yml` and `.github/workflows/release-notes-fold.yml`.
