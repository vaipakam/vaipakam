## alpha05 — switch "lend again what comes back" on a running Auto-lend (PR #5309)

Each Auto-lend has a setting for what happens when one of its loans is
repaid: the money can be lent again inside the same limits, or it can wait
for the lender as a claim. The app offered the choice only while an Auto-lend
was being set up. Now each running Auto-lend on Positions says which applies,
and whether that is the usual setting or the lender's own choice.

One button switches it. The review shows the setting now and after, says that
no money moves and no limit changes, and says when the platform's keeper does
not run the step on this network. The app checks the setting again before the
wallet is asked, and the finish card reports what the protocol recorded.

For VPFI, which is never lent again, and where the setting cannot be read, the
card says so and offers no button. The user guides now describe the setting as
it works: it belongs to each Auto-lend, and no keeper approval is involved. The
app's words about it are corrected too: money that is not lent again waits in
the lender's vault as a claim, and does not join the lending balance.

Advances #3934.
