## Review coverage asks for two security reads of our own (#5016)

A piece of contract code now counts as reviewed only after two security
reads by two threads that did not write it, each handed in before its reader
sees the other's result. The outside reviewer's normal pass is still
required beside them. The rule used to rely on the outside reviewer's
security pass for the second look. That pass is not always available, so
coverage no longer waits for it, and it counts as the second read whenever it
finishes.

The coverage record keeps the two reads as separate marks, so the report
shows which one a piece of code still owes. It refuses a second read by the
thread that made the first, or by the thread that wrote the fix under review.
The closing cross review by the fix's own writer is refused too. A second read
carries its own date, and none counts until a test of the readers, with faults
planted for it, has been caught in full.

One review now holds at most 1,000 lines, counted as the file stands with its
comments. A file that fits stays in one review, and a longer one is cut
between whole declarations with no line counted twice.

The check that stops a mainnet launch looked for the coverage figure under an
old name, so it would have refused even a complete record. It reads the
figure the tool writes now, and refuses a report that did not ask for every
mark.

The reasoning is in `docs/DesignsAndPlans/ReviewCoveragePassDesign.md`,
sections 2 and 3.2.

Advances #5016.
