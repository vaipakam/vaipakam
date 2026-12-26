## Thread — One Foundry version for every job (PR #5233)

Every GitHub job that compiles the contracts now uses the same version of the compiler tool, and that version is written in one place. Before this change three versions were named in ten workflow files, and the release gate ran on another one than the checks on a pull request.

The new version can run a deploy script against an existing build and refuse to compile again. That is what lets a deploy rehearsal compile once and stop at once when a file changed, instead of quietly spending an hour or more on a second compile. It is the first part of the plan to check and rehearse deploys on GitHub (#5225).

Tests and scripts are now compiled as they are written. The tool's newer versions rewrite them first, which made every test run after a build compile most of the scripts a second time; one deploy test after a build now compiles 2 files instead of 129.

A plan step that kept only the first line of an answer could fail by chance on the new version, because the reader closed before the writer was done. Those steps now read the whole answer. The local test chain of the new version also writes the system entries that a real Base block starts with, so the keeper's two-chain test no longer counts those as something somebody sent. It also gives every block a later time than the one before, which had put the test chain several minutes ahead of the clock on the page; the test setup now holds the chain's clock while it deploys. One app test handed a loan over within seconds of the request being posted, which the platform refuses by design, and now waits as the other tests do.

The gas figures were measured again on the new version, because a figure is only compared with figures of the same version. The design of the deploy rehearsal now says what a build digest and a signed result are, and that GitHub never sends a transaction.

> Caveat: the documentation jobs stay on an older version until their own move (#2011).
