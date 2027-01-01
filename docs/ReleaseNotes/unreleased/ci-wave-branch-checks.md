## Checks for pull requests into a wave branch, and nightly long tests

From the next wave on, each task merges as a small pull request into one wave branch, and the wave goes to main as one. Until now the checks ran only for pull requests into main, so a small one would have had none.

A pull request into a wave branch now runs the short checks: the contract build with its sizes and routing, the generated files, the deploy scenarios, the test suites the change can reach (at most 50; what is left out is named), the type checks and the unit tests. They carry their own names, so they can't stand in for the checks main asks for.

On nights when a wave branch moved, the full contract regression, the normal checks and the browser and keeper scenarios run on its tip, one branch at a time. A red night opens one issue, which closes itself after a green night.

The check that a change of behaviour names its statements, and carries a release note, now also runs on the pull request before it merges. It still only warns.

> Caveat: the suites are picked by the names a change can reach. One that reaches a changed contract only through another contract can be missed until the night.
