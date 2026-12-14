## Auto-lend — one due-window rule, scaled to the loan's term

The automatic steps around a loan's due date now share one rule, and the
rule scales with the term. The lead is the shorter of three days and half the
loan's current term. A continuation step (today the in-place extension) may
run from that lead before the due date. The reserve's repayment at the due
date may run from the borrower's own lead, cut to a third of the term-scaled
lead. Every window still closes at the grace end, so a step that could not
run before the due date can still run in grace, with the late fee.

On loans of six days or longer nothing changes: the extension opens three
days ahead and the repayment at most one day ahead, as before. On shorter
loans the windows shrink with the term, so no automatic step runs in the
first half of a loan. That replaces the old rule that an extension could not
run within a day of the loan's start, which on a two-day loan left only a few
hours and on a one-day loan none.

The rule lives in one library, and a new read on the loan clock reports it
for any active loan: when a continuation step may first run, when the
repayment may first run for the borrower's own lead, the due date, the grace
end and the lead itself. The keeper and the app read it instead of computing
the window. Pauses and a sequencer outage move it with the loan's deadlines.

The extension, its window read, the settings funding view and the standing
instruction plan all read the same library, so they cannot disagree. The
change reaches a chain by fresh deploy or the all-facets refresh; the curated
refresh scripts carry none of these facets.

Advances #4424. The keeper (#4425) and the app (#4426) move onto the new read
in their own changes.
