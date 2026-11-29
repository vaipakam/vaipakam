## Launch check: review findings closed (#3937)

Mainnet now waits for every finding of the review coverage pass to be
closed. The new check refuses a launch while any of these is true:

- a review-only pull request is still open;
- a review thread is unresolved, or has no closing line;
- a closing line names a fix that is not in the code being launched;
- a `review-finding` card is open in either repository;
- the coverage report is below 100% and an exception lacks the owner's
  acceptance;
- the committed findings report no longer matches the threads.

Any part the check cannot read also refuses, including a missing token.

The check runs in three places. The release gate requires it, and so does
the gate at the top of every broadcasting phase of the mainnet deploy. A
weekly run only reports.

This repository shows only the verdict and the counts per area. The
findings themselves stay in the private review repository, and the same
command writes the findings report for the auditors. The operating notes
are in `docs/ops/ReviewFindingsCheck.md`.

Closes #3937
