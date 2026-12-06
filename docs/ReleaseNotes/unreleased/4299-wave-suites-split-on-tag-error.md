## The wave suite runner splits a chunk solc cannot compile

The step that runs the top-level suites a wave's change reaches now handles
solc's internal "Tag too large for reserved space" error itself. In the fifth
wave's run, three chunks of 25 suites stopped on it although each suite
compiled alone, and the chunks had to be run again by hand at half size.

When a chunk stops on that error, the runner splits it in half and runs each
half, down to one suite. Any other failure, a compile error or a red test, is
reported red as before, without a retry. The summary says how many chunks were
split, and a stub test of the runner now runs in CI.

Closes #4299.
