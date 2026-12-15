## Infra — wave and basket parts run no CI (PR #TBD)

A piece of work bound for a wave now runs no CI while it is a draft PR into its wave or basket branch. Codex still reviews each part, and the builder still compiles and runs the touched typechecks and targeted tests locally. The wave's own PR into main runs the whole graph, and a merge to main runs it again. This is the owner's decision of 15 December, taken to stop spending runner time twice on the same code.

The main graph and the app unit tests now run on pushes to main only, no longer on every `claude/` branch. The app, alpha05, keeper and protocol end-to-end workflows and the proofs workflow run only for PRs into main. Every one of these except the app unit tests can still be started by hand on any branch, for a mid-wave check.

A part's ready line now means Codex has converged on it, not that CI is green. A failure the part introduced shows up on the wave PR, where it is fixed before that PR merges.
