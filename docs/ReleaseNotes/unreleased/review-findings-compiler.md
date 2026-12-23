## Thread — The review findings report and the deploy-lag check run again (PR #PRNUM)

Two scheduled checks stopped before they judged anything.

The weekly review findings report, and the release gate's job of the same name, read the contracts with the Solidity compiler, but neither job installed it. The weekly report never got as far as reading a finding, and the release gate would have refused every release. The compiler is now installed by one shared step, pinned by version and digest. The canonical spec's tests, which carried their own copy of that step, use the same one.

The hourly deploy-lag check refused the workspace file, because one folder is listed there by its own path instead of a pattern. It now reads both forms and still refuses any other by name.

Both gaps reached main because a pull request's run did not exercise the step that broke. It does now: the review findings self-test makes the coverage report, and the deploy-lag self-test reads the tree's own workspace and Worker list. Closes #5064.
