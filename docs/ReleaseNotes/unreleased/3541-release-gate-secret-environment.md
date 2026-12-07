## CI — The last repository-level secrets move into environments (PR #4276)

The two remaining workflow secrets that were still read outside an
environment now come only from one. The weekly review-findings report reads
its read-only review token from the `main-only` environment, like every other
scheduled job, and the release gate's "review findings closed" check reads the
same token from a new `release-gate` environment that admits only the release
branches and the version tags. A branch's edited copy of either workflow
therefore receives no secret.

A pull request into a release branch cannot reach that environment, so the
findings check is skipped there and the gate accepts the skip on a pull
request only; the push of the release branch and the tag run the check and
decide. The procedures document lists both secrets in their environments and
the owner steps that finish the move: create `release-gate`, put the token in
it and in `main-only`, delete the repository-level copies, and protect the
release branches and version tags so only the owner can create them.

Closes #3541
