## Preparing a deploy on GitHub has the memory its build needs

The build that prepares a deploy compiles the whole contract tree at once. With
the tree's present size that takes all the memory of GitHub's standard machine,
and the machine was shut down in the middle of the build. The normal checks
already add swap space before the same build. The deploy build, its checks and
its rehearsal now use that same step. Nothing about the contracts, the deploy
plan or the signed result changes.
