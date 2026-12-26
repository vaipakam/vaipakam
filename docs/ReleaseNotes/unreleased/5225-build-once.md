## Thread — A deploy uses the build that was rehearsed (PR #5237)

A deploy rehearsal now compiles the contracts once. Every deploy step after that runs on that build and refuses to compile again. If a source or an output file changed in between, the step stops at once and names the file. Before this change a step could quietly compile again, which cost up to an hour each time and meant that the code sent was not shown to be the code rehearsed.

The rehearsal also records a digest of every file the build produced. The first sending step of a deploy compares the build on disk with that digest and refuses when a single file differs, is missing or was added.

The checks that run before a deploy now work in a copy of the build and remove the copy afterwards, because a test run changes the compiler's own record of the build. The step that exports the contract interfaces, and the check that compares them, read them from the build too, which takes seconds instead of about ten minutes.

This is the second part of the plan to check and rehearse deploys on GitHub (#5225).

> Caveat: a later deploy step started by hand on a machine without the build now needs one build first; it stops and says so instead of building by itself.
