## Review coverage follows what code depends on (#4007, #4008)

The review coverage record can now take its first marks. Each piece of
contract code is identified by what it means: its own code and everything
its names resolve to. An edit to a shared check, a constant or an inherited
function therefore asks for a new review of the code that relies on it, and
of no other. A comment changes nothing, and code moved to another file keeps
its review.

Interfaces, copied upstream code and the linked libraries have no review of
their own. An edit to one of them asks for a new review of the code that uses
it. A reader's mark is refused unless it names the thread that read.

Inherited code that behaves differently in two contracts is reviewed once
for each. Each mark names the contract it was made in, and the report lists
every other place the same code sits.

The main storage record is longer than one review may be, so it is reviewed
in parts, cut at its fields. It counts as reviewed when every part is
reviewed and one reader has read the whole, and an edit to one field asks for all of them again. A function
that is too long is still refused: it is split in the source.

The pre-deploy check confirms every recorded mark against the code at the
commit it names, without building that commit. The reasoning is in
`docs/DesignsAndPlans/ReviewCoveragePassDesign.md`, sections 2.1, 3.2 and 4.

Closes #4007. Closes #4008.
