## Thread — The frozen code is read a second time before the audit tag

The whole contract tree will be read twice: once before the refactor, and once
more, fresh and in full, on the frozen commit after it. The second read is now
row A10 of the register of tests and reviews owed, and an audit or mainnet tag
is refused until it is complete. This advances #5016; the reading itself is
still ahead.

The existing coverage record could not show the second read. It follows each
piece of code by its content, so code the refactor carries over unchanged keeps
its first-round marks. The second round has a record of its own, in which each
run names the commit it read.

A run counts only when it was complete, found nothing serious, stayed inside
the proved size limit, and was made by a reader who did not work on that code
in the first round. A fix makes the whole unit run again, and so does a change
in a library the unit relies on. The check is asked when a tag's record is
written, when the tag is pushed and before a mainnet deploy, and prints counts
and names only, never a finding.

Two faults that would have kept the release gate red for ever are fixed with
it. The gate looked for the coverage figure under a name the coverage tool no
longer writes, and its job had no compiler to read the code with.

> Caveat: that a reader was shown none of the first round's findings is a working rule; no check can prove it.
